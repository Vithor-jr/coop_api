import { PartialType } from '@nestjs/swagger';
import { MediaCategory, MediaClub, EntryStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsDateString, IsEnum, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

export class CreateMediaDto {
  /** Opcional quando catalogId é informado (preenche título, gênero, páginas e categoria). */
  @IsOptional() @IsEnum(MediaCategory) category?: MediaCategory;
  @IsOptional() @IsString() @MaxLength(255) title?: string;
  @IsOptional() @IsString() @MaxLength(100) genre?: string;
  @IsOptional() @IsInt() @Min(1) totalPages?: number;
  @IsOptional() @IsEnum(EntryStatus) status?: EntryStatus;
  @IsOptional() @IsDateString() consumedOn?: string;
  @IsOptional() @IsUUID() catalogId?: string;
}
export class UpdateMediaDto extends PartialType(CreateMediaDto) {}

export class MediaQuery {
  @IsOptional() @IsEnum(MediaCategory) category?: MediaCategory;
  @IsOptional() @IsEnum(MediaClub) club?: MediaClub;
  @IsOptional() @IsEnum(EntryStatus) status?: EntryStatus;
}
export class BulkDeleteQuery extends MediaQuery {
  /** Obrigatório para apagar tudo sem filtro. */
  @IsOptional() all?: string;
}
export class RankingQuery {
  @IsOptional() @IsEnum(MediaCategory) category?: MediaCategory;
  @IsOptional() @IsEnum(MediaClub) club?: MediaClub;
}
export class RetrospectiveQuery extends RankingQuery {
  @Type(() => Number) @IsInt() @Min(1970) @Max(2200) year: number;
}
export class RateDto {
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 1 }) @Min(0) @Max(10) rating: number;
  @IsOptional() @IsString() comment?: string;
}
export class CreateGoalDto {
  @IsInt() @Min(1) pagesTarget: number;
  @IsDateString() deadline: string;
}
export class UpdateGoalDto {
  @IsOptional() @IsInt() @Min(0) pagesRead?: number;
  @IsOptional() @IsInt() @Min(1) pagesTarget?: number;
  @IsOptional() @IsDateString() deadline?: string;
}
export class CatalogSearchQuery {
  @IsString() q: string;
  @IsOptional() @IsEnum(MediaCategory) category?: MediaCategory;
  /** Se "true" e a categoria for book/comic, consulta também o Open Library e salva no catálogo. */
  @IsOptional() external?: string;
}
export class CreateCatalogDto {
  @IsEnum(MediaCategory) category: MediaCategory;
  @IsString() @MaxLength(255) title: string;
  @IsOptional() @IsString() creator?: string;
  @IsOptional() @IsInt() releaseYear?: number;
  @IsOptional() @IsString() genre?: string;
  @IsOptional() @IsInt() @Min(1) totalPages?: number;
  @IsOptional() @IsString() coverUrl?: string;
}
