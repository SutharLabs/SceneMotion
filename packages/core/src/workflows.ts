import { z } from 'zod';

// Mirrors the source contract `workflows/workflows.schema.json`.
export const WORKFLOWS_PATH = 'workflows/workflows.json';
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const id = z.string().max(64).regex(ID);
const unique = (values: string[]) => new Set(values).size === values.length;
const exportDimension = z.number().int().min(64).max(16384);
export const WorkflowDeliverySchema = z.object({
  export: z.tuple([exportDimension, exportDimension]).optional(),
  voiceover: z.literal('none').optional()
}).strict();
const WorkflowEntrySchema = z.object({
  title: z.string().min(1).max(80),
  summary: z.string().min(1).max(400),
  formats: z.array(z.enum(['16:9', '9:16', '1:1', '4:5'])).min(1),
  defaultStyle: id.nullable(),
  preferDefaultStyle: z.boolean().optional(),
  delivery: WorkflowDeliverySchema.optional(),
  styles: z.array(id).refine(unique, 'Workflow styles must be unique.'),
  skills: z.array(id).refine(unique, 'Workflow skills must be unique.'),
  steps: z.array(id).min(1),
  // 'folder' marks tool workflows that need no style; it is reported, never run.
  scaffold: z.enum(['style', 'folder']).optional()
}).strict();
export const WorkflowsFileSchema = z.object({
  $schema: z.string().optional(),
  schemaVersion: z.literal(1),
  steps: z.record(id, z.string().min(1).max(2000)),
  workflows: z.record(id, WorkflowEntrySchema)
}).strict().superRefine((file, context) => {
  for (const [workflow, entry] of Object.entries(file.workflows)) {
    for (const step of entry.steps) if (!Object.hasOwn(file.steps, step)) context.addIssue({ code: 'custom', path: ['workflows', workflow, 'steps'], message: `Unknown step '${step}'.` });
    if (entry.defaultStyle && entry.styles.length && !entry.styles.includes(entry.defaultStyle)) context.addIssue({ code: 'custom', path: ['workflows', workflow, 'defaultStyle'], message: 'The default style must be one of the listed styles.' });
    if (entry.preferDefaultStyle && !entry.defaultStyle) context.addIssue({ code: 'custom', path: ['workflows', workflow, 'preferDefaultStyle'], message: 'preferDefaultStyle needs a defaultStyle.' });
  }
});
export type WorkflowDelivery = z.infer<typeof WorkflowDeliverySchema>;
export type WorkflowsFile = z.infer<typeof WorkflowsFileSchema>;
export type WorkflowEntry = z.infer<typeof WorkflowEntrySchema>;
