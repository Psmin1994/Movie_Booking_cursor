import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";

@Injectable()
export class DevScreeningCreateGuard implements CanActivate {
  canActivate(_context: ExecutionContext): boolean {
    const nodeEnv = process.env.NODE_ENV;
    const allow = process.env.ALLOW_DEV_SCREENING_CREATE;

    const envAllowed = nodeEnv === "development" || nodeEnv === "test";
    if (envAllowed && allow === "true") {
      return true;
    }

    throw new ForbiddenException(
      "Screening create is not allowed in this environment",
    );
  }
}
