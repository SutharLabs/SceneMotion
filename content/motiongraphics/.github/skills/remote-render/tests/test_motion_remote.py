import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from argparse import Namespace
from pathlib import Path
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "motion_remote.py"
SPEC = importlib.util.spec_from_file_location("motion_remote", SCRIPT)
remote = importlib.util.module_from_spec(SPEC)
with patch.object(sys, "path", [str(SCRIPT.parent), *sys.path]):
    SPEC.loader.exec_module(remote)

BGL_ROOT = "/nobackup/bgl-render-user/MotionGraphics"
BGL = {
    "name": "bgl-ads-fixture",
    "host": "bgl-ads-fixture",
    "user": "bgl-render-user",
    "root": BGL_ROOT,
    "workspaceEnv": ".tools/render-env.sh",
    "engines": ["hyperframes"],
}
LEGACY = {"name": "other", "host": "legacy.example.invalid"}
AVAILABLE = {"ok": True, "why": "test node is available", "busy": 0}


class RemoteRoutingTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {
            "MOTION_REMOTE": "", "MOTION_REMOTE_NODE": "", "MOTION_REMOTE_HOST": "",
        }))
        self.enterContext(patch.object(remote, "CFG", {
            **remote.CFG, "enabled": True, "root": "/root/motion", "user": "legacy-render-user",
        }))
        self.enterContext(patch.object(remote, "NODES", [BGL, LEGACY]))
        self.enterContext(patch.object(remote, "NODE", LEGACY))

    def test_roots_and_ssh_login_are_selected_per_node(self):
        self.assertEqual(remote.root_for(BGL), BGL_ROOT)
        self.assertEqual(remote.jobs_for(BGL), f"{BGL_ROOT}/.jobs")
        self.assertEqual(remote.root_for(LEGACY), "/root/motion")
        self.assertEqual(remote.jobs_for(LEGACY), "/root/motion/.jobs")
        self.assertEqual(remote.ssh_cmd(node=BGL)[-1], "bgl-render-user@bgl-ads-fixture")
        self.assertEqual(remote.ssh_cmd(node=LEGACY)[-1], "legacy-render-user@legacy.example.invalid")

    def test_bgl_cannot_use_a_different_workspace_root(self):
        with self.assertRaisesRegex(RuntimeError, BGL_ROOT):
            remote.root_for({**BGL, "root": "/nobackup/bgl-render-user/OtherProject"})

    def test_probe_reads_the_target_nodes_jobs_before_switching_nodes(self):
        with patch.object(remote, "reachable", return_value=True), patch.object(remote, "sh", return_value="2\n") as sh:
            result = remote.probe(BGL)
        self.assertTrue(result["ok"])
        self.assertEqual(result["busy"], 2)
        self.assertIn(f"{BGL_ROOT}/.jobs", sh.call_args.args[0])
        self.assertEqual(sh.call_args.kwargs["node"], BGL)
        self.assertEqual(remote.root_for(), "/root/motion")

    def test_bgl_accepts_hyperframes_renders(self):
        with patch.object(remote, "probe", return_value=AVAILABLE) as probe:
            node, _ = remote.pick_node(BGL["name"], engine="hyperframes")
        self.assertEqual(node, BGL)
        self.assertEqual(remote.root_for(), BGL_ROOT)
        probe.assert_called_once_with(BGL)

    def test_automatic_render_selection_skips_bgl_for_other_engines(self):
        for engine in ("blender", "unreal", "remotion", "custom"):
            with self.subTest(engine=engine), patch.object(remote, "probe", return_value=AVAILABLE) as probe:
                node, _ = remote.pick_node(engine=engine)
                self.assertEqual(node, LEGACY)
                probe.assert_called_once_with(LEGACY)

    def test_explicit_bgl_selection_rejects_blender_and_unreal_before_probing(self):
        for engine in ("blender", "unreal"):
            with self.subTest(engine=engine), patch.object(remote, "probe") as probe:
                node, reason = remote.pick_node(BGL["name"], engine=engine)
                self.assertIsNone(node)
                self.assertIn(BGL["name"], reason)
                self.assertIn(engine, reason.lower())
                probe.assert_not_called()

    def test_bgl_restrictions_cannot_be_relaxed_by_the_engine_list(self):
        bgl = {**BGL, "engines": ["hyperframes", "blender", "unreal"]}
        self.assertTrue(remote.node_supports(bgl, "hyperframes", "render"))
        for engine in ("blender", "unreal"):
            with self.subTest(engine=engine):
                self.assertFalse(remote.node_supports(bgl, engine, "render"))

    def test_pinned_unsupported_render_never_stages_or_runs_locally(self):
        args = Namespace(project="fixture", node=BGL["name"], local=False, no_fallback=False,
                         extra=[], extra_args=[], workers=None, comp=None, priority="auto")
        for engine in ("blender", "unreal"):
            with (
                self.subTest(engine=engine),
                patch.object(remote, "resolve_project", return_value=Path("fixture")),
                patch.object(remote, "project_engine", return_value=engine),
                patch.object(remote, "probe", return_value=AVAILABLE) as probe,
                patch.object(remote, "profile", side_effect=AssertionError("Unsupported render was profiled")),
                patch.object(remote, "push") as push,
                patch.object(remote, "local_render") as local_render,
            ):
                self.assertEqual(remote.cmd_render(args), 2)
                probe.assert_not_called()
                push.assert_not_called()
                local_render.assert_not_called()

    def test_environment_pin_applies_the_same_bgl_restrictions(self):
        args = Namespace(project="fixture", node=None, local=False, no_fallback=False,
                         extra=[], extra_args=[])
        with (
            patch.dict(os.environ, {"MOTION_REMOTE_NODE": BGL["name"]}),
            patch.object(remote, "resolve_project", return_value=Path("fixture")),
            patch.object(remote, "project_engine", return_value="unreal"),
            patch.object(remote, "pick_node") as pick_node,
            patch.object(remote, "local_render") as local_render,
        ):
            self.assertEqual(remote.cmd_render(args), 2)
        pick_node.assert_not_called()
        local_render.assert_not_called()

    def test_bgl_is_skipped_for_automatic_custom_shell_jobs(self):
        with patch.object(remote, "probe", return_value=AVAILABLE) as probe:
            node, _ = remote.pick_node(engine="hyperframes", operation="run")
        self.assertEqual(node, LEGACY)
        probe.assert_called_once_with(LEGACY)

    def test_explicit_bgl_rejects_custom_shell_job_before_staging(self):
        args = Namespace(project="fixture", node=BGL["name"], command=["./render.sh"],
                         pull=[], priority="auto", detach=True, verbose=False)
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            (project / "explainer.json").write_text("{}", encoding="utf-8")
            with (
                patch.object(remote, "resolve_project", return_value=project),
                patch.object(remote, "probe", return_value=AVAILABLE) as probe,
                patch.object(remote, "push") as push,
                patch.object(remote, "start_job") as start_job,
            ):
                self.assertEqual(remote.cmd_run(args), 2)
                probe.assert_not_called()
                push.assert_not_called()
                start_job.assert_not_called()

    def test_bgl_is_skipped_for_standalone_pushes_and_tts(self):
        for operation in ("push", "tts"):
            with self.subTest(operation=operation), patch.object(remote, "probe", return_value=AVAILABLE) as probe:
                node, _ = remote.pick_node(engine="hyperframes", operation=operation)
                self.assertEqual(node, LEGACY)
                probe.assert_called_once_with(LEGACY)

    def test_dedicated_render_markers_take_priority_in_mixed_projects(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            (project / "explainer.json").write_text("{}", encoding="utf-8")
            self.assertEqual(remote.project_engine(project), "hyperframes")

            (project / "scenes").mkdir()
            script = project / "render.ps1"
            script.write_text("blender --background", encoding="utf-8")
            self.assertEqual(remote.project_engine(project), "blender")

            script.unlink()
            unreal_dir = project / "game"
            unreal_dir.mkdir()
            (unreal_dir / "Fixture.uproject").write_text("{}", encoding="utf-8")
            self.assertEqual(remote.project_engine(project), "unreal")


class VerifiedRenderCollectionTests(unittest.TestCase):
    def setUp(self):
        workspace = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(patch.object(remote, "WS", workspace))
        self.enterContext(patch.object(remote, "NODES", [BGL]))
        self.enterContext(patch.object(remote, "NODE", BGL))
        self.project = workspace / "projects" / "test-channel" / "fixture"
        self.output = "renders/fixture.mp4"
        self.local = self.project / self.output
        self.local.parent.mkdir(parents=True)
        self.local.write_bytes(b"previous Windows export")
        job_id = "fixture-20261203-120000-fixture"
        self.receipt = {
            "id": job_id,
            "node": BGL["name"],
            "rdir": remote.staged_render_dir(self.project, job_id),
            "outputs": [self.output],
            "final_render": True,
        }
        remote.write_job_meta(self.project, self.receipt)

    def stage_download(self, proj, outputs, *, rdir, destination, verify_files):
        self.assertEqual(proj, self.project)
        self.assertEqual(outputs, [self.output])
        self.assertEqual(rdir, self.receipt["rdir"])
        self.assertTrue(verify_files)
        self.assertNotEqual(destination, self.project)
        staged = destination / self.output
        staged.parent.mkdir(parents=True)
        staged.write_bytes(b"new Windows export")
        return {self.output: remote.file_sha256(staged)}

    def test_cleanup_sees_verified_final_video_and_saved_windows_receipt(self):
        def verify(path):
            self.assertEqual(path.read_bytes(), b"new Windows export")
            self.assertEqual(self.local.read_bytes(), b"previous Windows export")

        def clean(_script, workspace, staged, jobs, job_id, project, *, timeout):
            receipt = remote.job_meta(self.project)
            self.assertTrue(receipt["collected"])
            self.assertTrue(receipt["cleanup_pending"])
            self.assertEqual(receipt["verified_videos"][self.output], remote.file_sha256(self.local))
            self.assertEqual(self.local.read_bytes(), b"new Windows export")
            self.assertEqual(workspace, BGL_ROOT)
            self.assertEqual(staged, self.receipt["rdir"])
            self.assertEqual(jobs, f"{BGL_ROOT}/.jobs")
            self.assertEqual(job_id, self.receipt["id"])
            self.assertEqual(project, "projects/test-channel/fixture")

        with (
            patch.object(remote, "pull", side_effect=self.stage_download),
            patch.object(remote, "verify_video", side_effect=verify) as decode,
            patch.object(remote, "_save_log") as save_log,
            patch.object(remote, "sh", side_effect=clean) as cleanup,
        ):
            self.assertEqual(remote.finish(self.project, self.receipt, 0), 0)
        decode.assert_called_once()
        save_log.assert_called_once_with(self.project, self.receipt, required=True)
        cleanup.assert_called_once()
        self.assertFalse(remote.job_meta(self.project)["cleanup_pending"])

    def test_verification_failure_preserves_current_export_and_remote_stage(self):
        with (
            patch.object(remote, "pull", side_effect=self.stage_download),
            patch.object(remote, "verify_video", side_effect=RuntimeError("invalid video")),
            patch.object(remote, "_save_log") as save_log,
            patch.object(remote, "sh") as cleanup,
        ):
            with self.assertRaisesRegex(RuntimeError, "invalid video"):
                remote.finish(self.project, self.receipt, 0)
        self.assertEqual(self.local.read_bytes(), b"previous Windows export")
        self.assertEqual(remote.job_meta(self.project), self.receipt)
        save_log.assert_not_called()
        cleanup.assert_not_called()

    def test_cleanup_retry_reuses_verified_windows_video(self):
        with (
            patch.object(remote, "pull", side_effect=self.stage_download) as pull,
            patch.object(remote, "verify_video") as decode,
            patch.object(remote, "_save_log"),
            patch.object(remote, "sh", side_effect=[RuntimeError("VPN disconnected"), ""]) as cleanup,
            patch.object(remote, "resolve_project", return_value=self.project),
            patch.object(remote, "probe", return_value=AVAILABLE) as probe,
        ):
            self.assertEqual(remote.finish(self.project, self.receipt, 0), 1)
            waiting = remote.job_meta(self.project)
            self.assertTrue(waiting["cleanup_pending"])
            self.assertEqual(remote.cmd_poll(Namespace(project="fixture")), 0)
        pull.assert_called_once()
        decode.assert_called_once()
        probe.assert_called_once_with(BGL)
        self.assertEqual(cleanup.call_count, 2)
        self.assertFalse(remote.job_meta(self.project)["cleanup_pending"])

    def test_cleanup_script_requires_success_and_only_removes_this_job(self):
        workspace = self.project.parents[2]
        jobs = workspace / ".jobs"
        jobs.mkdir()
        staging = workspace / "work" / "render-jobs"
        job_id = self.receipt["id"]
        project = "projects/test-channel/fixture"
        stage = staging / job_id / project
        stage.mkdir(parents=True)
        other_job = staging / "other-job"
        other_job.mkdir()
        scheduler = jobs / "scheduler-kept.py"
        scheduler.touch()
        tools = workspace / ".tools"
        tools.mkdir()
        record = jobs / f"{job_id}.json"
        record.write_text(json.dumps({**self.receipt, "project": project, "rdir": str(stage)}), encoding="utf-8")
        command = [sys.executable, "-B", "-c", remote.CLEANUP_SRC, str(workspace), str(stage),
                   str(jobs), job_id, project]

        failed = subprocess.run(command, capture_output=True, text=True)
        self.assertNotEqual(failed.returncode, 0)
        self.assertTrue(stage.is_dir())
        self.assertTrue(record.is_file())

        (jobs / f"{job_id}.state").write_text("FINISHED\n", encoding="utf-8")
        (jobs / f"{job_id}.exit").write_text("0\n", encoding="utf-8")
        cleaned = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(cleaned.returncode, 0, cleaned.stderr)
        self.assertFalse((staging / job_id).exists())
        self.assertFalse(record.exists())
        self.assertTrue(other_job.is_dir())
        self.assertTrue(tools.is_dir())
        self.assertTrue(scheduler.is_file())


if __name__ == "__main__":
    unittest.main()
