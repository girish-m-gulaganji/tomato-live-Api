import { Router } from "express";
import { authenticate } from "../../middleware/auth.middleware";
import * as authController from "./auth.controller";

const authRouter = Router();

authRouter.post("/register", authController.register);
authRouter.post("/login", authController.login);
authRouter.get("/me", authenticate, authController.me);

export default authRouter;
