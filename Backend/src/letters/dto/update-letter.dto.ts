import { IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdateLetterDto {
  @IsObject()
  fieldValues: Record<string, string>;

  /** The letter's Notes (printed above the sign-off); blank removes them, omitted leaves them. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  /**
   * This letter's own wording (HTML, same subset and {{key}} placeholders as a template body).
   * Omitted leaves it as it is; null goes back to the template's wording.
   */
  @IsOptional() // also lets null through
  @IsString()
  @MaxLength(100000)
  bodyHtml?: string | null;
}
