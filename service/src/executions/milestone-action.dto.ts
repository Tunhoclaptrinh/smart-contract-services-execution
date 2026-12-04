import { VND_PATTERN } from "@sc/nest-common";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsISO8601,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

export class Invoice {
  @IsString() @Matches(/\S/) symbol!: string;
  @IsString() @Matches(/\S/) number!: string;
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  issueDate!: string;
  @IsString() @Matches(/\S/) sellerTaxCode!: string;
  @IsString() @Matches(/\S/) buyerTaxCode!: string;
  @Matches(VND_PATTERN) netVnd!: string;
  @Matches(/^\d+(\.\d+)?$/) vatRatePct!: string;
  @Matches(VND_PATTERN) vatVnd!: string;
  @Matches(VND_PATTERN) amountVnd!: string;
}

export class EvidenceInput {
  @IsString() @IsNotEmpty() eventType!: string;
  @IsString() @Matches(/\S/) @MaxLength(255) fileName!: string;
  @Matches(/^[a-f0-9]{64}$/) sha256!: string;
  @IsOptional() @IsString() mediaType?: string;
  @IsOptional() @IsString() @MaxLength(64) documentId?: string;
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => Invoice)
  invoice?: Invoice;
}

export class EvidenceBatchInput {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(16)
  @ValidateNested({ each: true })
  @Type(() => EvidenceInput)
  items!: EvidenceInput[];
}

export class ApprovalInput {
  @IsOptional() @IsString() note?: string;
}

export class RequiredNote {
  @IsString() @Matches(/\S/) @MaxLength(4000) note!: string;
}

export class ExceptionProposalInput {
  @IsString() @Matches(/\S/) @MaxLength(255) eventId!: string;
  @IsString() @Matches(/\S/) @MaxLength(2000) reason!: string;
}

export class ExceptionDecisionInput {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

export class ExceptionListQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional()
  @IsIn(["OPEN", "PROPOSED", "DECIDED"])
  state?: "OPEN" | "PROPOSED" | "DECIDED";
  @IsOptional() @IsString() @MaxLength(200) search?: string;
}

export class DisputeResolution extends RequiredNote {
  @IsIn(["RESOLVE", "REQUEST_INFO"]) option!: "RESOLVE" | "REQUEST_INFO";
}
