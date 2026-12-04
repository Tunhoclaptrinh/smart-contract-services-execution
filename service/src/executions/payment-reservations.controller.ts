import { timingSafeEqual } from "node:crypto";
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Put,
  Res,
} from "@nestjs/common";
import type { Response } from "express";
import { IsIn, IsString, IsUUID, Matches, MaxLength } from "class-validator";
import {
  CurrentUser,
  Public,
  RequirePermission,
  createValidationPipe,
  type Actor,
} from "@sc/nest-common";
import { PaymentReservationsService } from "./payment-reservations";

class ReservePayment {
  @IsUUID() evaluationId!: string;
  @Matches(/^[a-f0-9]{64}$/) decisionSha256!: string;
  @Matches(/^(0|[1-9][0-9]*)$/) @MaxLength(30) payableVnd!: string;
}

class ConfirmPayment {
  @IsString() @Matches(/\S/) @MaxLength(255) orderId!: string;
}

class CancelPayment {
  @IsIn(["PAYMENT_ORDER_CREATE_FAILED"]) reason!: "PAYMENT_ORDER_CREATE_FAILED";
}

const validation = createValidationPipe();
const body = (
  metatype:
    typeof ReservePayment | typeof ConfirmPayment | typeof CancelPayment,
) => ({
  transform: (value: unknown) =>
    validation.transform(value, { type: "body", metatype }),
});

function requirePayment(provided?: string) {
  const expected = Buffer.from(process.env.EXECUTION_PAYMENT_KEY ?? "");
  const actual = Buffer.from(provided ?? "");
  if (
    expected.length < 32 ||
    expected.length !== actual.length ||
    !timingSafeEqual(expected, actual)
  )
    throw new ForbiddenException("PAYMENT_SERVICE_REQUIRED");
}

@Controller("milestones/:id/payment-reservations/:reservationId")
export class PaymentReservationsController {
  constructor(
    @Inject(PaymentReservationsService)
    private readonly reservations: PaymentReservationsService,
  ) {}

  @Put()
  @RequirePermission("payments:transfer")
  async reserve(
    @CurrentUser() actor: Actor,
    @Headers("x-payment-key") key: string | undefined,
    @Param("id") id: string,
    @Param("reservationId", ParseUUIDPipe) reservation: string,
    @Body(body(ReservePayment)) input: ReservePayment,
    @Res({ passthrough: true }) response: Response,
  ) {
    requirePayment(key);
    const result = await this.reservations.reserve(
      actor,
      id,
      reservation,
      input,
    );
    response.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return result.data;
  }

  @Get()
  @Public()
  get(
    @Headers("x-payment-key") key: string | undefined,
    @Param("id") id: string,
    @Param("reservationId", ParseUUIDPipe) reservation: string,
  ) {
    requirePayment(key);
    return this.reservations.get(id, reservation);
  }

  @Put("confirmation")
  @Public()
  confirm(
    @Headers("x-payment-key") key: string | undefined,
    @Param("id") id: string,
    @Param("reservationId", ParseUUIDPipe) reservation: string,
    @Body(body(ConfirmPayment)) input: ConfirmPayment,
  ) {
    requirePayment(key);
    return this.reservations.update(id, reservation, input.orderId.trim());
  }

  @Put("cancellation")
  @Public()
  cancel(
    @Headers("x-payment-key") key: string | undefined,
    @Param("id") id: string,
    @Param("reservationId", ParseUUIDPipe) reservation: string,
    @Body(body(CancelPayment)) _input: CancelPayment,
  ) {
    requirePayment(key);
    return this.reservations.update(id, reservation);
  }
}
