import { Router, type NextFunction, type Request, type Response } from "express";
import { env } from "../../config/env";
import { ApiError } from "../../utils/api-error";
import { createActors } from "./eval.controller";

function requireEvalEnabled(_req: Request, _res: Response, next: NextFunction): void {
  const override = process.env.EVAL_ENABLED;
  const enabled = override !== undefined ? override === "true" : env.EVAL_ENABLED;

  if (!enabled) {
    next(ApiError.notFound("Route not found"));
    return;
  }

  next();
}

const evalRouter = Router();

evalRouter.use(requireEvalEnabled);
evalRouter.post("/actors", createActors);

export default evalRouter;
