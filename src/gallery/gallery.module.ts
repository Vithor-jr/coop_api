import { BadRequestException, Body, Controller, Delete, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { randomUUID } from 'crypto';
import { createReadStream } from 'fs';
import { mkdir, unlink, writeFile } from 'fs/promises';
import { extname, join, resolve } from 'path';
import { memoryStorage } from 'multer';
import type { Response } from 'express';
import { AuthUser, CurrentUser } from '../common/auth.types';
import { PrismaService } from '../prisma/prisma.service';

const MAX_BYTES = 100 * 1024 * 1024;
const ALLOWED = /^(image\/(jpeg|png|webp|gif|heic|heif)|video\/(mp4|quicktime|webm))$/;

class AlbumDto {
  @IsString() @MaxLength(120) name: string;
}
class UploadDto {
  @IsOptional() @IsUUID() albumId?: string;
  @IsOptional() @IsString() caption?: string;
  @IsOptional() @IsDateString() takenAt?: string;
}
class UpdateFileDto {
  @IsOptional() @IsUUID() albumId?: string;
  @IsOptional() @IsString() caption?: string;
}
class FileQuery {
  @IsOptional() @IsUUID() albumId?: string;
}

/**
 * Armazenamento em disco local (UPLOAD_DIR). A coluna storage_key guarda o caminho relativo,
 * então trocar para S3/R2 é só reimplementar put/get/delete abaixo.
 */
@Injectable()
export class GalleryService {
  private root = resolve(process.env.UPLOAD_DIR ?? './uploads');
  constructor(private prisma: PrismaService) {}

  createAlbum(u: AuthUser, dto: AlbumDto) { return this.prisma.galleryAlbum.create({ data: { name: dto.name, coupleId: u.coupleId, createdById: u.id } }); }
  albums(coupleId: string) { return this.prisma.galleryAlbum.findMany({ where: { coupleId }, orderBy: { createdAt: 'desc' } }); }
  async removeAlbum(coupleId: string, id: string) { const r = await this.prisma.galleryAlbum.deleteMany({ where: { id, coupleId } }); if (!r.count) throw new NotFoundException(); return { ok: true }; }

  private async checkAlbum(coupleId: string, albumId?: string) {
    if (albumId && !(await this.prisma.galleryAlbum.findFirst({ where: { id: albumId, coupleId } }))) throw new NotFoundException('Álbum não encontrado');
  }

  async upload(u: AuthUser, file: { buffer: Buffer; mimetype: string; size: number; originalname: string } | undefined, dto: UploadDto) {
    if (!file) throw new BadRequestException('Envie o arquivo no campo "file"');
    if (!ALLOWED.test(file.mimetype)) throw new BadRequestException('Tipo de arquivo não suportado');
    await this.checkAlbum(u.coupleId, dto.albumId);
    const key = `${u.coupleId}/${randomUUID()}${extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '')}`;
    const path = join(this.root, key);
    await mkdir(join(this.root, u.coupleId), { recursive: true });
    await writeFile(path, file.buffer);
    return this.prisma.galleryFile.create({
      data: { coupleId: u.coupleId, uploadedById: u.id, albumId: dto.albumId, kind: file.mimetype.startsWith('video/') ? 'video' : 'photo', storageKey: key, mimeType: file.mimetype, sizeBytes: BigInt(file.size), caption: dto.caption, takenAt: dto.takenAt ? new Date(dto.takenAt) : undefined },
    });
  }

  list(coupleId: string, q: FileQuery) { return this.prisma.galleryFile.findMany({ where: { coupleId, albumId: q.albumId }, orderBy: [{ takenAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }], take: 200 }); }

  private async find(coupleId: string, id: string) {
    const f = await this.prisma.galleryFile.findFirst({ where: { id, coupleId } });
    if (!f) throw new NotFoundException('Arquivo não encontrado');
    return f;
  }
  async update(coupleId: string, id: string, dto: UpdateFileDto) { await this.find(coupleId, id); await this.checkAlbum(coupleId, dto.albumId); return this.prisma.galleryFile.update({ where: { id }, data: dto }); }

  async stream(coupleId: string, id: string, res: Response) {
    const f = await this.find(coupleId, id);
    res.set({ 'Content-Type': f.mimeType, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
    return new StreamableFile(createReadStream(join(this.root, f.storageKey)));
  }

  async remove(coupleId: string, id: string) {
    const f = await this.find(coupleId, id);
    await this.prisma.galleryFile.delete({ where: { id } });
    await unlink(join(this.root, f.storageKey)).catch(() => undefined);
    return { ok: true };
  }
}

@ApiTags('gallery') @ApiBearerAuth() @Controller('gallery')
export class GalleryController {
  constructor(private s: GalleryService) {}
  @Post('albums') createAlbum(@CurrentUser() u: AuthUser, @Body() d: AlbumDto) { return this.s.createAlbum(u, d); }
  @Get('albums') albums(@CurrentUser() u: AuthUser) { return this.s.albums(u.coupleId); }
  @Delete('albums/:id') removeAlbum(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.s.removeAlbum(u.coupleId, id); }

  @ApiConsumes('multipart/form-data')
  @Post('files') @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_BYTES } }))
  upload(@CurrentUser() u: AuthUser, @UploadedFile() file: any, @Body() d: UploadDto) { return this.s.upload(u, file, d); }
  @Get('files') list(@CurrentUser() u: AuthUser, @Query() q: FileQuery) { return this.s.list(u.coupleId, q); }
  @Get('files/:id/content') content(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) { return this.s.stream(u.coupleId, id, res); }
  @Patch('files/:id') update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateFileDto) { return this.s.update(u.coupleId, id, d); }
  @Delete('files/:id') remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.s.remove(u.coupleId, id); }
}

@Module({ controllers: [GalleryController], providers: [GalleryService] })
export class GalleryModule {}
