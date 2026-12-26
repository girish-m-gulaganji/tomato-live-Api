import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../../utils/api-error";
import { askSupport } from "./support.service";
import { supportAskSchema } from "./support.validation";

export async function ask(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user) {
      throw ApiError.unauthorized("Authentication required");
    }

    const input = supportAskSchema.parse(req.body);
    const result = await askSupport(input.order_id, input.question, req.user);

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
