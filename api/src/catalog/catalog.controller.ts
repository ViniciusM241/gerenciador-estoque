import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { InjectConnection } from '@nestjs/sequelize';
import type { Response } from 'express';
import type { Sequelize } from 'sequelize';
import { z } from 'zod';
import { sql } from '../common/db.js';
import { businessError, notFound } from '../common/errors.js';
import { normCode, normText } from '../common/text.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { getFile, putFile } from '../common/file-storage.js';
import { CurrentUser, type AuthUser } from '../common/user.decorator.js';
import { addAlias, aliasKind, CATALOG_KINDS, catalogUsage, deleteCatalogEntry, mergeCatalogEntry, removeAlias, type CatalogKind } from './catalog-admin.js';
import { Color, GarmentType, Print, Size, StockItem } from '../database/models/index.js';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional();
const colorCreate = z.object({ name: z.string().trim().min(1).max(60), hex });
const colorUpdate = z.object({ name: z.string().trim().min(1).max(60).optional(), hex, active: z.boolean().optional() });
const typeCreate = z.object({ name: z.string().trim().min(1).max(60), isDefault: z.boolean().optional() });
const typeUpdate = typeCreate.partial();
const sizeCreate = z.object({ code: z.string().trim().min(1).max(30), sortOrder: z.number().int().default(0) });
const sizeUpdate = z.object({ code: z.string().trim().min(1).max(30).optional(), sortOrder: z.number().int().optional() });
const printCreate = z.object({ name: z.string().trim().min(1).max(120), code: z.string().trim().min(1).max(40) });
const printUpdate = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  code: z.string().trim().min(1).max(40).optional(),
  active: z.boolean().optional(),
});
const itemFields = {
  minQty: z.number().int().min(0).nullable().optional(),
  unitCost: z.number().min(0).nullable().optional(),
};
const gridCreate = z.object({
  garmentTypeId: z.string().uuid(),
  colorIds: z.array(z.string().uuid()).min(1),
  sizeIds: z.array(z.string().uuid()).min(1),
  ...itemFields,
});
const printItemCreate = z.object({ printId: z.string().uuid(), ...itemFields });
const itemUpdate = z.object({ ...itemFields, active: z.boolean().optional() });
const mergeBody = z.object({ targetId: z.string().uuid() }).strict();
const aliasBody = z.object({ text: z.string().trim().min(1).max(60) }).strict();

function kindParam(kind: string): CatalogKind {
  if (!(CATALOG_KINDS as readonly string[]).includes(kind)) notFound('Cadastro');
  return kind as CatalogKind;
}


const IMAGE_TYPES: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };

/** A Vercel limita o corpo da requisição a 4,5 MB. */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

@Controller()
export class CatalogController {
  constructor(@InjectConnection() private readonly sequelize: Sequelize) {}

  /** Tudo que o navegador precisa para ler variações e montar composições. */
  @Get('catalog')
  async catalog() {
    const live = { where: { mergedIntoId: null } };
    const [colors, garmentTypes, sizes, prints, items, aliases] = await Promise.all([
      Color.findAll({ ...live, order: [['name', 'ASC']] }),
      GarmentType.findAll({ ...live, order: [['isDefault', 'DESC'], ['name', 'ASC']] }),
      Size.findAll({ ...live, order: [['sortOrder', 'ASC'], ['code', 'ASC']] }),
      Print.findAll({ ...live, order: [['code', 'ASC']] }),
      sql(
        this.sequelize,
        `SELECT id, kind, garment_type_id, color_id, size_id, print_id, min_qty,
                unit_cost, active, on_hand, reserved, incoming
           FROM v_stock_items WHERE NOT archived`,
      ),
      this.aliases(),
    ]);
    return { colors, garmentTypes, sizes, prints, items, aliases };
  }

  /** Cadastros migrados: o nome antigo continua sendo lido como o destino. */
  private async aliases() {
    const final = (table: string, col: string, itemCol: string) =>
      sql(
        this.sequelize,
        `WITH RECURSIVE chain AS (
           SELECT id AS alias_id, merged_into_id AS target_id FROM ${table} WHERE merged_into_id IS NOT NULL
           UNION ALL
           SELECT c.alias_id, x.merged_into_id FROM chain c JOIN ${table} x ON x.id = c.target_id WHERE x.merged_into_id IS NOT NULL
         )
         SELECT a.id, a.${col} AS alias, c.target_id AS "targetId",
                NOT EXISTS (SELECT 1 FROM stock_items si WHERE si.${itemCol} = a.id) AS removable
           FROM chain c JOIN ${table} a ON a.id = c.alias_id JOIN ${table} tg ON tg.id = c.target_id
          WHERE tg.merged_into_id IS NULL ORDER BY 1`,
      );
    const [colors, sizes, prints, garmentTypes] = await Promise.all([
      final('colors', 'name_norm', 'color_id'),
      final('sizes', 'code', 'size_id'),
      final('prints', 'code_norm', 'print_id'),
      final('garment_types', 'name', 'garment_type_id'),
    ]);
    return { colors, sizes, prints, garmentTypes };
  }

  // ---- Exclusão e migração (cores, tamanhos, tipos, estampas) ----
  @Get('catalog/:kind/:id/usage')
  usage(@Param('kind') kind: string, @Param('id', ParseUUIDPipe) id: string) {
    return catalogUsage(this.sequelize, kindParam(kind), id);
  }

  @Delete('catalog/:kind/:id')
  remove(@Param('kind') kind: string, @Param('id', ParseUUIDPipe) id: string) {
    return deleteCatalogEntry(this.sequelize, kindParam(kind), id);
  }

  @Post('catalog/:kind/:id/merge')
  @HttpCode(200)
  merge(
    @Param('kind') kind: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(mergeBody)) body: z.infer<typeof mergeBody>,
    @CurrentUser() user: AuthUser,
  ) {
    return mergeCatalogEntry(this.sequelize, kindParam(kind), id, body.targetId, user.id);
  }

  /** Outra grafia do mesmo cadastro: "Off-white" na planilha passa a ser lido como "Off white". */
  @Post('catalog/:kind/:id/aliases')
  addAlias(@Param('kind') kind: string, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(aliasBody)) body: z.infer<typeof aliasBody>) {
    return addAlias(this.sequelize, aliasKind(kind), id, body.text);
  }

  @Delete('catalog/:kind/aliases/:aliasId')
  removeAlias(@Param('kind') kind: string, @Param('aliasId', ParseUUIDPipe) aliasId: string) {
    return removeAlias(this.sequelize, aliasKind(kind), aliasId);
  }

  // ---- Cores ----
  @Post('colors')
  createColor(@Body(new ZodPipe(colorCreate)) body: z.infer<typeof colorCreate>) {
    return Color.create({ name: body.name, nameNorm: normText(body.name), hex: body.hex ?? null });
  }

  @Patch('colors/:id')
  async updateColor(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(colorUpdate)) body: z.infer<typeof colorUpdate>) {
    const color = (await Color.findByPk(id)) ?? notFound('Cor');
    if (body.name !== undefined) color.set({ name: body.name, nameNorm: normText(body.name) });
    if (body.hex !== undefined) color.hex = body.hex;
    if (body.active !== undefined) color.active = body.active;
    return color.save();
  }

  // ---- Tipos de peça ----
  @Post('garment-types')
  async createType(@Body(new ZodPipe(typeCreate)) body: z.infer<typeof typeCreate>) {
    return this.sequelize.transaction(async (transaction) => {
      if (body.isDefault) await GarmentType.update({ isDefault: false }, { where: { isDefault: true }, transaction });
      return GarmentType.create({ name: body.name, isDefault: !!body.isDefault }, { transaction });
    });
  }

  @Patch('garment-types/:id')
  async updateType(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(typeUpdate)) body: z.infer<typeof typeUpdate>) {
    return this.sequelize.transaction(async (transaction) => {
      const type = (await GarmentType.findByPk(id, { transaction })) ?? notFound('Tipo de peça');
      if (body.isDefault) await GarmentType.update({ isDefault: false }, { where: { isDefault: true }, transaction });
      if (body.name !== undefined) type.name = body.name;
      if (body.isDefault !== undefined) type.isDefault = body.isDefault;
      return type.save({ transaction });
    });
  }

  // ---- Tamanhos ----
  @Post('sizes')
  createSize(@Body(new ZodPipe(sizeCreate)) body: z.infer<typeof sizeCreate>) {
    return Size.create({ code: normCode(body.code), sortOrder: body.sortOrder });
  }

  @Patch('sizes/:id')
  async updateSize(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(sizeUpdate)) body: z.infer<typeof sizeUpdate>) {
    const size = (await Size.findByPk(id)) ?? notFound('Tamanho');
    if (body.code !== undefined) size.code = normCode(body.code);
    if (body.sortOrder !== undefined) size.sortOrder = body.sortOrder;
    return size.save();
  }

  // ---- Estampas ----
  @Post('prints')
  createPrint(@Body(new ZodPipe(printCreate)) body: z.infer<typeof printCreate>) {
    return Print.create({ name: body.name, code: body.code, codeNorm: normCode(body.code) });
  }

  @Patch('prints/:id')
  async updatePrint(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(printUpdate)) body: z.infer<typeof printUpdate>) {
    const print = (await Print.findByPk(id)) ?? notFound('Estampa');
    if (body.name !== undefined) print.name = body.name;
    if (body.code !== undefined) print.set({ code: body.code, codeNorm: normCode(body.code) });
    if (body.active !== undefined) print.active = body.active;
    return print.save();
  }

  /** Imagens ficam em armazenamento privado; só são servidas a usuários autenticados. */
  @Post('prints/:id/image')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES } }))
  async uploadImage(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file?: { buffer: Buffer; mimetype: string; size: number }) {
    const print = (await Print.findByPk(id)) ?? notFound('Estampa');
    if (!file) businessError('Envie um arquivo de imagem');
    const ext = IMAGE_TYPES[file.mimetype];
    if (!ext) businessError('Formato aceito: PNG, JPEG ou WEBP');
    const rel = `prints/${print.id}${ext}`;
    await putFile(rel, file.buffer, file.mimetype);
    print.imagePath = rel;
    return print.save();
  }

  @Get('prints/:id/image')
  async image(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const print = await Print.findByPk(id);
    if (!print?.imagePath) notFound('Imagem');
    const stored = await getFile(print.imagePath);
    if (!stored) notFound('Imagem');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('Content-Type', stored.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(stored.body);
  }

  // ---- Itens de estoque ----
  /** Grade: cria várias combinações cor × tamanho de uma vez; ignora as que já existem. */
  @Post('stock-items/grid')
  async createGrid(@Body(new ZodPipe(gridCreate)) body: z.infer<typeof gridCreate>) {
    const rows = await sql<{ id: string }>(
      this.sequelize,
      `INSERT INTO stock_items (kind, garment_type_id, color_id, size_id, min_qty, unit_cost)
       SELECT 'garment', $1, c, s, $4, $5
         FROM unnest($2::uuid[]) AS c CROSS JOIN unnest($3::uuid[]) AS s
       ON CONFLICT (garment_type_id, color_id, size_id) WHERE kind = 'garment' DO NOTHING
       RETURNING id`,
      [body.garmentTypeId, body.colorIds, body.sizeIds, body.minQty ?? null, body.unitCost ?? null],
    );
    const total = body.colorIds.length * body.sizeIds.length;
    return { created: rows.length, existing: total - rows.length };
  }

  @Post('stock-items/print')
  async createPrintItem(@Body(new ZodPipe(printItemCreate)) body: z.infer<typeof printItemCreate>) {
    const existing = await StockItem.findOne({ where: { kind: 'print', printId: body.printId } });
    if (existing) return existing;
    return StockItem.create({
      kind: 'print',
      printId: body.printId,
      minQty: body.minQty ?? null,
      unitCost: body.unitCost ?? null,
    });
  }

  @Patch('stock-items/:id')
  async updateItem(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(itemUpdate)) body: z.infer<typeof itemUpdate>) {
    const item = (await StockItem.findByPk(id)) ?? notFound('Item');
    if (body.minQty !== undefined) item.minQty = body.minQty;
    if (body.unitCost !== undefined) item.unitCost = body.unitCost === null ? null : String(body.unitCost);
    if (body.active !== undefined) item.active = body.active;
    return item.save();
  }
}
