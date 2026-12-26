import type { NextFunction, Request, Response } from "express";
import { generateEvalActors } from "./eval.service";
import { evalActorsSchema } from "./eval.validation";

export async function createActors(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const input = evalActorsSchema.parse(req.body);
    const result = await generateEvalActors(input);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
