import { IsDateString, IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export const E164 = /^\+[1-9][0-9]{7,14}$/;

export class RegisterDto {
  @IsString() @MinLength(2) @MaxLength(100) name: string;
  @IsDateString() birthDate: string;
  @IsEmail() @MaxLength(255) email: string;
  @IsOptional() @Matches(E164, { message: 'phone deve estar no formato E.164, ex.: +5592999999999' }) phone?: string;
  @IsString() @MinLength(8) @MaxLength(72) password: string;
}
export class LoginDto {
  @IsEmail() email: string;
  @IsString() password: string;
}
export class RefreshDto {
  @IsString() refreshToken: string;
}
export class CodeDto {
  @IsString() @Matches(/^\d{6}$/) code: string;
}
export class ForgotPasswordDto {
  @IsEmail() email: string;
}
export class ResetPasswordDto {
  @IsString() token: string;
  @IsString() @MinLength(8) @MaxLength(72) newPassword: string;
}
