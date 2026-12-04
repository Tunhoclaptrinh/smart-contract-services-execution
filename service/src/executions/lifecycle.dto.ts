import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

export class LifecycleNote {
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

export class LifecycleVote extends LifecycleNote {
  @IsIn(["ACCEPT", "REJECT"]) choice!: "ACCEPT" | "REJECT";
}

export class ScheduleChange {
  @IsInt() @Min(1) sequence!: number;
  @IsISO8601({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) dueDate!: string;
}

export class AmendmentInput {
  @IsString() @Matches(/\S/) @MaxLength(2000) reason!: string;
  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  endDate?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ScheduleChange)
  dueDates?: ScheduleChange[];
}
