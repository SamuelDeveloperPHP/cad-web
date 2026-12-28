import { z } from 'zod';

const layerPattern = z.string().trim().min(1).max(80);

/** Nome, camadas (com `*`) e responsaveis de uma disciplina. */
export const disciplineSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    layers: z.array(layerPattern).min(1).max(200),
    userIds: z.array(z.string().uuid()).max(500).default([]),
  })
  .strict();
