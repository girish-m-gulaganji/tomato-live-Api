import { NextFunction, Request, Response, Router } from "express";
import { prisma } from "../../config/database";
import { sendSuccess } from "../../utils/api-response";

const restaurantsRouter = Router();

restaurantsRouter.get("/", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const restaurants = await prisma.restaurant.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
        latitude: true,
        longitude: true,
        isActive: true
      },
      orderBy: { name: "asc" }
    });

    const data = restaurants.map((restaurant) => ({
      id: restaurant.id,
      name: restaurant.name,
      latitude: restaurant.latitude.toFixed(6),
      longitude: restaurant.longitude.toFixed(6),
      isActive: restaurant.isActive
    }));

    sendSuccess(res, data, "Active restaurants retrieved", 200);
  } catch (error) {
    next(error);
  }
});

export default restaurantsRouter;
