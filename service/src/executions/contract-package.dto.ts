import { applyDecorators } from "@nestjs/common";
import { VND_PATTERN, type ContractPackageV1 } from "@sc/nest-common";
import { Type } from "class-transformer";
import {
  ArrayMinSize,
  Equals,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from "class-validator";

const Text = () => applyDecorators(IsString(), IsNotEmpty());
const DateOnly = () =>
  applyDecorators(
    IsDateString({ strict: true }),
    Matches(/^\d{4}-\d{2}-\d{2}$/),
  );
const Vnd = () => Matches(VND_PATTERN);
const Sha256 = () => Matches(/^[a-f0-9]{64}$/);
const WhenDefined = () => ValidateIf((_object, value) => value !== undefined);

class ContractDto {
  @Text() id!: string;
  @Text() code!: string;
  @Text() title!: string;
  @Text() type!: string;
  @Vnd() valueVnd!: string;
  @DateOnly() start!: string;
  @DateOnly() end!: string;
  @Text() approvalPolicy!: string;
  @IsOptional() @Text() legalProfile?: string;
  @WhenDefined() @IsBoolean() autoReleaseAllowed?: boolean;
}

class PartyDto {
  @Text() id!: string;
  @Text() name!: string;
  @IsOptional() @Text() taxCode?: string;
  @IsOptional() @Vnd() approvalLimitVnd?: string;
}

class PartiesDto {
  @Type(() => PartyDto) @IsObject() @ValidateNested() buyer!: PartyDto;
  @Type(() => PartyDto) @IsObject() @ValidateNested() supplier!: PartyDto;
}

class MilestoneDto {
  @IsInt() @Min(1) sequence!: number;
  @Text() type!: string;
  @DateOnly() due!: string;
  @Matches(/^\d+(\.\d{1,2})?$/) percent!: string;
  @Vnd() plannedVnd!: string;
  @IsArray() @IsString({ each: true }) requiredEvents!: string[];
  @IsArray() @IsString({ each: true }) approvalRoles!: string[];
  @IsOptional() @IsInt() @Min(0) graceDays?: number;
  @IsOptional() @Text() penaltyRatePct?: string;
  @IsOptional() @Text() maxPenaltyPct?: string;
  @IsOptional() @IsBoolean() latePenalty?: boolean;
  @WhenDefined() @Matches(/\S/) ruleScope?: string;
  @WhenDefined() @IsString() requiredCondition?: string;
  @WhenDefined() @Equals("ALL") conditionLogic?: "ALL";
  @WhenDefined() @IsBoolean() invoiceRequired?: boolean;
  @WhenDefined() @IsBoolean() approvalRequired?: boolean;
  @WhenDefined()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  approvalQuorum?: number;
  @WhenDefined() @IsBoolean() holdOnOpenDispute?: boolean;
}

class MemberDto {
  @Text() userId!: string;
  @IsIn(["BUYER", "SUPPLIER"]) side!: "BUYER" | "SUPPLIER";
  @Text() duty!: string;
  @IsOptional() @IsArray() @IsInt({ each: true }) milestones?: number[];
  @IsOptional() @IsArray() @IsString({ each: true }) eventTypes?: string[];
}

class DocumentDto {
  @Text() id!: string;
  @Sha256() sha256!: string;
  @IsDateString({ strict: true }) sealedAt!: string;
}

class SignatureDto {
  @IsInt() @Min(1) step!: number;
  @Text() signerId!: string;
  @IsDateString({ strict: true }) signedAt!: string;
  @IsIn(["SIMULATED", "DIGITAL"]) level!: "SIMULATED" | "DIGITAL";
}

class RuleSetDto {
  @Text() id!: string;
  @Text() version!: string;
  @IsOptional() @Sha256() sha256?: string;
}

export class ContractPackageDto implements ContractPackageV1 {
  @Equals("SCW_CONTRACT_PACKAGE_V1") schema!: "SCW_CONTRACT_PACKAGE_V1";
  @Type(() => ContractDto) @IsObject() @ValidateNested() contract!: ContractDto;
  @Type(() => PartiesDto) @IsObject() @ValidateNested() parties!: PartiesDto;
  @Type(() => MilestoneDto)
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  milestones!: MilestoneDto[];
  @Type(() => MemberDto)
  @IsArray()
  @ValidateNested({ each: true })
  members!: MemberDto[];
  @Type(() => DocumentDto) @IsObject() @ValidateNested() document!: DocumentDto;
  @Type(() => SignatureDto)
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  signatures!: SignatureDto[];
  @Type(() => RuleSetDto) @IsObject() @ValidateNested() ruleSet!: RuleSetDto;
}
