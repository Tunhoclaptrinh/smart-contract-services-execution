import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from "@nestjs/common";
import {
  CurrentUser,
  Public,
  permissionsFor,
  signActorToken,
  type Actor,
  type Role,
} from "@sc/nest-common";
import { IsEmail, IsString } from "class-validator";
import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { validateMockBody } from "./validate";

class EmailInput {
  @IsEmail() email!: string;
}
class LoginInput extends EmailInput {
  @IsString() password!: string;
}

function account(
  id: string,
  role: Role,
  displayName: string,
  organizationId: string,
  organization: string,
): Actor {
  return {
    id,
    role,
    displayName,
    organizationId,
    email: `${id.replace(/^u-/, "")}@tv4.test`,
    roleChipOrganization: organization,
    partyId: organizationId,
    title: "Demo TV4",
    permissions: permissionsFor(role),
    active: true,
  };
}

const accounts = [
  account(
    "u-owner",
    "CONTRACT_OWNER",
    "Demo · Chủ hợp đồng",
    "B010",
    "Nova An",
  ),
  account(
    "u-finance",
    "FINANCE_APPROVER",
    "Demo · Phê duyệt tài chính",
    "B010",
    "Nova An",
  ),
  account(
    "u-legal",
    "LEGAL_REVIEWER",
    "Demo · Cán bộ hợp đồng",
    "B010",
    "Nova An",
  ),
  account("u-supplier", "SUPPLIER", "Demo · Nhà cung cấp", "S015", "Phú Minh"),
  account(
    "u-novaan-controller",
    "ADMIN_AUDITOR",
    "Demo · Kiểm soát viên",
    "B010",
    "Nova An",
  ),
  account(
    "u-outside",
    "CONTRACT_OWNER",
    "Demo · Ngoài phạm vi",
    "B999",
    "Tổ chức khác",
  ),
  account("u-sysadmin", "SYSTEM_ADMIN", "Demo · Quản trị", "OPS", "Demo TV4"),
];

const refreshCookie = "sc_tv4_mock";
const cookieOptions = {
  httpOnly: true,
  sameSite: "strict" as const,
  path: "/api/v1/auth",
};
const refreshDuration = 2 * 60 * 60 * 1000;

@Controller("auth")
export class MockAuthController {
  private readonly sessions = new Map<
    string,
    { user: Actor; expiresAt: number }
  >();

  @Get("demo-accounts")
  @Public()
  listAccounts() {
    return {
      enabled: true,
      accounts: accounts.map(
        ({
          email,
          displayName,
          role,
          organizationId,
          roleChipOrganization,
          partyId,
        }) => ({
          email,
          displayName,
          role,
          organizationId,
          organization: roleChipOrganization,
          partyId,
          contracts: ["B010", "S015"].includes(organizationId)
            ? ["CT0103", "CT0104"]
            : [],
        }),
      ),
      organizations: [],
    };
  }

  @Post("demo-login")
  @Public()
  @HttpCode(200)
  demoLogin(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.loginAs(validateMockBody(EmailInput, body).email, req, res);
  }

  @Post("login")
  @Public()
  @HttpCode(200)
  login(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { email, password } = validateMockBody(LoginInput, body);
    if (password !== "demo-tv4")
      throw new UnauthorizedException("INVALID_CREDENTIALS");
    return this.loginAs(email, req, res);
  }

  @Get("me")
  me(@CurrentUser() actor: Actor) {
    return actor;
  }

  @Post("refresh")
  @Public()
  @HttpCode(200)
  refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const sessionId = this.sessionId(req);
    const session = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    if (!session || session.expiresAt <= Date.now())
      throw new UnauthorizedException("INVALID_SESSION");
    return this.startSession(session.user, res);
  }

  @Post("logout")
  @Public()
  @HttpCode(200)
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.sessions.delete(this.sessionId(req));
    res.clearCookie(refreshCookie, cookieOptions);
    return { signedOut: true };
  }

  private loginAs(email: string, req: Request, res: Response) {
    const user = accounts.find((actor) => actor.email === email.toLowerCase());
    if (!user) throw new UnauthorizedException("INVALID_CREDENTIALS");
    this.sessions.delete(this.sessionId(req));
    return this.startSession(user, res);
  }

  private startSession(user: Actor, res: Response) {
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= Date.now()) this.sessions.delete(id);
    }
    const id = randomUUID();
    this.sessions.set(id, { user, expiresAt: Date.now() + refreshDuration });
    res.cookie(refreshCookie, id, {
      ...cookieOptions,
      maxAge: refreshDuration,
    });
    return { user, token: signActorToken(user) };
  }

  private sessionId(req: Request) {
    const prefix = `${refreshCookie}=`;
    return (
      req.headers.cookie
        ?.split(";")
        .map((item) => item.trim())
        .find((item) => item.startsWith(prefix))
        ?.slice(prefix.length) ?? ""
    );
  }
}
