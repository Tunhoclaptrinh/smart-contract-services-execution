import { BadRequestException } from "@nestjs/common";
import { plainToInstance, type ClassConstructor } from "class-transformer";
import { validateSync } from "class-validator";

export function validateMockBody<T extends object>(
  type: ClassConstructor<T>,
  body: unknown,
) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new BadRequestException("INVALID_INPUT");
  }
  const dto = plainToInstance(type, body);
  if (
    validateSync(dto, { whitelist: true, forbidNonWhitelisted: true }).length
  ) {
    throw new BadRequestException("INVALID_INPUT");
  }
  return dto;
}
