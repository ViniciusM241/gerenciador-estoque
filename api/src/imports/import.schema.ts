import { z } from 'zod';

const isoDate = z.string().datetime({ offset: true });

/**
 * Uma linha já filtrada pelo navegador. `.strict()` rejeita qualquer campo a
 * mais: dados de compradores (nome, telefone, endereço, CPF...) não têm como
 * chegar ao banco nem por engano.
 */
export const importRowSchema = z
  .object({
    externalId: z.string().trim().min(1).max(64),
    externalStatus: z.string().trim().min(1).max(300),
    returnStatus: z.string().trim().max(300).nullable(),
    tracking: z.string().trim().max(120).nullable(),
    shipBy: isoDate.nullable(),
    orderedAt: isoDate,
    paidAt: isoDate.nullable(),
    productRef: z.string().trim().min(1).max(120),
    productTitle: z.string().trim().min(1).max(500),
    skuRaw: z.string().trim().max(200),
    variationName: z.string().trim().max(300),
    qty: z.number().int().positive().max(10_000),
    returnedQty: z.number().int().min(0).max(10_000),
  })
  .strict();

const keys = z.array(z.string().trim().min(1).max(200)).max(20_000);
const links = z.array(z.object({ key: z.string().trim().min(1).max(200), targetId: z.string().uuid() }).strict()).max(5_000);

/**
 * Escolhas feitas na prévia: cadastros desmarcados e a configuração dos
 * anúncios novos. Sem `exclude`, vale a sugestão padrão.
 */
export const importOptionsSchema = z
  .object({
    exclude: z.object({ colors: keys, sizes: keys, prints: keys, garments: keys, printItems: keys }).strict().optional(),
    /** Grafias novas que são um cadastro existente ("Off-white" = "Off white"): viram vínculo em vez de cadastro. */
    links: z.object({ colors: links, sizes: links, prints: links }).strict().optional(),
    listings: z
      .array(
        z
          .object({
            productRef: z.string().trim().min(1).max(120),
            piecesPerUnit: z.number().int().min(1).max(50),
            printMode: z.enum(['none', 'in_variation', 'custom']),
          })
          .strict(),
      )
      .max(5_000)
      .optional(),
  })
  .strict();

export const importPayloadSchema = z
  .object({
    fileName: z.string().trim().min(1).max(255),
    fileHash: z.string().regex(/^[0-9a-f]{64}$/),
    rows: z.array(importRowSchema).min(1).max(50_000),
    options: importOptionsSchema.optional(),
  })
  .strict();

export type ImportRow = z.infer<typeof importRowSchema>;
export type ImportPayload = z.infer<typeof importPayloadSchema>;
export type ImportOptions = z.infer<typeof importOptionsSchema>;
