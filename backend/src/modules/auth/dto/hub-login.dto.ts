import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class HubLoginDto {
  /** Token de lancamento emitido pelo Hub Apps (`?sso_token=`). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  token!: string;
}
