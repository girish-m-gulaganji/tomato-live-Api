import bcrypt from "bcryptjs";
import { PrismaClient, RiderAvailability, UserRole } from "@prisma/client";

const prisma = new PrismaClient();
const SALT_ROUNDS = 10;

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to run development seed script in production.");
  }

  const devPassword = process.env.SEED_DEFAULT_PASSWORD || "TomatoLiveDev!123";
  const passwordHash = await bcrypt.hash(devPassword, SALT_ROUNDS);

  // 1 Admin user
  await prisma.user.upsert({
    where: { email: "admin@tomatolive.dev" },
    update: {},
    create: {
      name: "Tomato Admin",
      email: "admin@tomatolive.dev",
      passwordHash,
      role: UserRole.ADMIN
    }
  });

  // 2 Customer users
  const customers = [
    { name: "Alice Customer", email: "alice@tomatolive.dev" },
    { name: "Bob Customer", email: "bob@tomatolive.dev" }
  ];

  for (const customer of customers) {
    await prisma.user.upsert({
      where: { email: customer.email },
      update: {},
      create: {
        name: customer.name,
        email: customer.email,
        passwordHash,
        role: UserRole.CUSTOMER
      }
    });
  }

  // 2 Restaurant users + Restaurant records
  const restaurants = [
    {
      ownerName: "Spice Garden Owner",
      email: "spicegarden@tomatolive.dev",
      restaurantName: "Spice Garden",
      latitude: "12.971599",
      longitude: "77.594566"
    },
    {
      ownerName: "Urban Bites Owner",
      email: "urbanbites@tomatolive.dev",
      restaurantName: "Urban Bites",
      latitude: "12.935193",
      longitude: "77.624481"
    }
  ];

  for (const entry of restaurants) {
    const owner = await prisma.user.upsert({
      where: { email: entry.email },
      update: {},
      create: {
        name: entry.ownerName,
        email: entry.email,
        passwordHash,
        role: UserRole.RESTAURANT
      }
    });

    await prisma.restaurant.upsert({
      where: { userId: owner.id },
      update: {},
      create: {
        name: entry.restaurantName,
        latitude: entry.latitude,
        longitude: entry.longitude,
        userId: owner.id
      }
    });
  }

  // 3 Rider users + Rider records
  const riders = [
    {
      name: "Rider One",
      email: "rider1@tomatolive.dev",
      capacity: 3,
      latitude: "12.975000",
      longitude: "77.590000"
    },
    {
      name: "Rider Two",
      email: "rider2@tomatolive.dev",
      capacity: 4,
      latitude: "12.960000",
      longitude: "77.610000"
    },
    {
      name: "Rider Three",
      email: "rider3@tomatolive.dev",
      capacity: 2,
      latitude: "12.940000",
      longitude: "77.620000"
    }
  ];

  for (const entry of riders) {
    const user = await prisma.user.upsert({
      where: { email: entry.email },
      update: {},
      create: {
        name: entry.name,
        email: entry.email,
        passwordHash,
        role: UserRole.RIDER
      }
    });

    await prisma.rider.upsert({
      where: { userId: user.id },
      update: {},
      create: {
        userId: user.id,
        capacity: entry.capacity,
        activeLoad: 0,
        availabilityStatus: RiderAvailability.AVAILABLE,
        latitude: entry.latitude,
        longitude: entry.longitude,
        lastLocationAt: new Date()
      }
    });
  }

  console.log("Development seed completed: 1 admin, 2 customers, 2 restaurants, 3 riders.");
}

main()
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Unknown seed error";
    console.error("Seed failed:", message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
