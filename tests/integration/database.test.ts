import { randomUUID } from "node:crypto";
import {
  OfferStatus,
  OrderStatus,
  PaymentStatus,
  Prisma,
  PrismaClient,
  RiderAvailability,
  UserRole
} from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const testDatabaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const prisma = new PrismaClient({
  datasources: testDatabaseUrl ? { db: { url: testDatabaseUrl } } : undefined
});

const runPrefix = `dbtest-${randomUUID().slice(0, 8)}`;
const createdOrderIds: string[] = [];
const createdRestaurantIds: string[] = [];
const createdRiderIds: string[] = [];
const createdUserIds: string[] = [];
const createdWebhookEventIds: string[] = [];

function uniqueEmail(label: string): string {
  return `${runPrefix}-${label}-${randomUUID().slice(0, 6)}@example.com`;
}

async function createTestUser(role: UserRole, label: string) {
  const user = await prisma.user.create({
    data: {
      name: `Test ${label}`,
      email: uniqueEmail(label),
      passwordHash: "$2a$10$testhashplaceholderfortestingonly000000000000000000",
      role
    }
  });
  createdUserIds.push(user.id);
  return user;
}

describe("PostgreSQL / Prisma database integration", () => {
  beforeAll(async () => {
    await prisma.$connect();
    await prisma.$queryRaw`SELECT 1`;
  });

  afterAll(async () => {
    if (createdOrderIds.length > 0) {
      await prisma.payment.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.dispatchOffer.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.orderItem.deleteMany({ where: { orderId: { in: createdOrderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    if (createdRiderIds.length > 0) {
      await prisma.riderLocationHistory.deleteMany({ where: { riderId: { in: createdRiderIds } } });
      await prisma.rider.deleteMany({ where: { id: { in: createdRiderIds } } });
    }
    if (createdRestaurantIds.length > 0) {
      await prisma.restaurant.deleteMany({ where: { id: { in: createdRestaurantIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    if (createdWebhookEventIds.length > 0) {
      await prisma.webhookEvent.deleteMany({ where: { id: { in: createdWebhookEventIds } } });
    }
    await prisma.$disconnect();
  });

  it("1. creates a user", async () => {
    const user = await createTestUser(UserRole.CUSTOMER, "create");
    expect(user.id).toBeTruthy();
    expect(user.role).toBe(UserRole.CUSTOMER);
  });

  it("2. prevents duplicate user email", async () => {
    const first = await createTestUser(UserRole.CUSTOMER, "dup-email");

    await expect(
      prisma.user.create({
        data: {
          name: "Duplicate",
          email: first.email,
          passwordHash: first.passwordHash,
          role: UserRole.CUSTOMER
        }
      })
    ).rejects.toThrow();
  });

  it("3. creates a restaurant and prevents duplicate ownership per user", async () => {
    const owner = await createTestUser(UserRole.RESTAURANT, "rest-owner");
    const restaurant = await prisma.restaurant.create({
      data: {
        name: "Test Kitchen",
        latitude: new Prisma.Decimal("12.971599"),
        longitude: new Prisma.Decimal("77.594566"),
        userId: owner.id
      }
    });
    createdRestaurantIds.push(restaurant.id);
    expect(restaurant.userId).toBe(owner.id);

    await expect(
      prisma.restaurant.create({
        data: {
          name: "Second Kitchen",
          latitude: new Prisma.Decimal("12.971599"),
          longitude: new Prisma.Decimal("77.594566"),
          userId: owner.id
        }
      })
    ).rejects.toThrow();
  });

  it("4. creates a rider and prevents duplicate rider profile per user", async () => {
    const riderUser = await createTestUser(UserRole.RIDER, "rider-user");
    const rider = await prisma.rider.create({
      data: {
        userId: riderUser.id,
        capacity: 3,
        activeLoad: 0,
        availabilityStatus: RiderAvailability.AVAILABLE,
        latitude: new Prisma.Decimal("12.975000"),
        longitude: new Prisma.Decimal("77.590000"),
        lastLocationAt: new Date()
      }
    });
    createdRiderIds.push(rider.id);
    expect(rider.capacity).toBe(3);

    await expect(
      prisma.rider.create({
        data: {
          userId: riderUser.id,
          capacity: 2,
          activeLoad: 0,
          latitude: new Prisma.Decimal("12.975000"),
          longitude: new Prisma.Decimal("77.590000")
        }
      })
    ).rejects.toThrow();
  });

  it("5-9. creates order, multiple items, dispatch offers (one accepted), payments, and status history", async () => {
    const customer = await createTestUser(UserRole.CUSTOMER, "order-cust");
    const restOwner = await createTestUser(UserRole.RESTAURANT, "order-rest");
    const riderUser1 = await createTestUser(UserRole.RIDER, "order-rider1");
    const riderUser2 = await createTestUser(UserRole.RIDER, "order-rider2");

    const restaurant = await prisma.restaurant.create({
      data: {
        name: "Order Kitchen",
        latitude: new Prisma.Decimal("12.971599"),
        longitude: new Prisma.Decimal("77.594566"),
        userId: restOwner.id
      }
    });
    createdRestaurantIds.push(restaurant.id);

    const rider1 = await prisma.rider.create({
      data: {
        userId: riderUser1.id,
        capacity: 3,
        activeLoad: 0,
        availabilityStatus: RiderAvailability.AVAILABLE,
        latitude: new Prisma.Decimal("12.975000"),
        longitude: new Prisma.Decimal("77.590000")
      }
    });
    const rider2 = await prisma.rider.create({
      data: {
        userId: riderUser2.id,
        capacity: 3,
        activeLoad: 0,
        availabilityStatus: RiderAvailability.AVAILABLE,
        latitude: new Prisma.Decimal("12.976000"),
        longitude: new Prisma.Decimal("77.591000")
      }
    });
    createdRiderIds.push(rider1.id, rider2.id);

    const idempotencyKey = `${runPrefix}-idem-1`;
    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        status: OrderStatus.PLACED,
        total: new Prisma.Decimal("499.50"),
        idempotencyKey
      }
    });
    createdOrderIds.push(order.id);

    // 6. Multiple order items
    const items = await prisma.orderItem.createMany({
      data: [
        { orderId: order.id, productName: "Margherita Pizza", quantity: 1, price: new Prisma.Decimal("299.50") },
        { orderId: order.id, productName: "Garlic Bread", quantity: 2, price: new Prisma.Decimal("100.00") }
      ]
    });
    expect(items.count).toBe(2);

    // 7. Dispatch offers + partial unique index preventing two ACCEPTED offers per order
    const expiresAt = new Date(Date.now() + 60_000);
    await prisma.dispatchOffer.create({
      data: {
        orderId: order.id,
        riderId: rider1.id,
        status: OfferStatus.ACCEPTED,
        expiresAt,
        acceptedAt: new Date()
      }
    });
    await prisma.dispatchOffer.create({
      data: {
        orderId: order.id,
        riderId: rider2.id,
        status: OfferStatus.PENDING,
        expiresAt
      }
    });

    await expect(
      prisma.dispatchOffer.create({
        data: {
          orderId: order.id,
          riderId: rider2.id,
          status: OfferStatus.ACCEPTED,
          expiresAt,
          acceptedAt: new Date()
        }
      })
    ).rejects.toThrow();

    // 8. Payment records + unique providerEventId when supplied
    const providerEventId = `${runPrefix}-evt-pay-1`;
    const payment = await prisma.payment.create({
      data: {
        orderId: order.id,
        amount: new Prisma.Decimal("499.50"),
        status: PaymentStatus.SUCCEEDED,
        providerEventId
      }
    });
    expect(payment.status).toBe(PaymentStatus.SUCCEEDED);

    await expect(
      prisma.payment.create({
        data: {
          orderId: order.id,
          amount: new Prisma.Decimal("499.50"),
          status: PaymentStatus.PENDING,
          providerEventId
        }
      })
    ).rejects.toThrow();

    // 9. Order status history
    const history = await prisma.orderStatusHistory.create({
      data: {
        orderId: order.id,
        previousStatus: null,
        newStatus: OrderStatus.PLACED
      }
    });
    expect(history.newStatus).toBe(OrderStatus.PLACED);

    // 13. Customer-scoped idempotency uniqueness
    await expect(
      prisma.order.create({
        data: {
          customerId: customer.id,
          restaurantId: restaurant.id,
          status: OrderStatus.PLACED,
          total: new Prisma.Decimal("100.00"),
          idempotencyKey
        }
      })
    ).rejects.toThrow();
  });

  it("10. enforces foreign key relationships", async () => {
    await expect(
      prisma.order.create({
        data: {
          customerId: randomUUID(),
          restaurantId: randomUUID(),
          status: OrderStatus.PLACED,
          total: new Prisma.Decimal("50.00"),
          idempotencyKey: `${runPrefix}-fk-fail`
        }
      })
    ).rejects.toThrow();
  });

  it("11-12. rejects invalid quantities and negative amounts", async () => {
    const customer = await createTestUser(UserRole.CUSTOMER, "check-cust");
    const restOwner = await createTestUser(UserRole.RESTAURANT, "check-rest");

    const restaurant = await prisma.restaurant.create({
      data: {
        name: "Check Kitchen",
        latitude: new Prisma.Decimal("12.971599"),
        longitude: new Prisma.Decimal("77.594566"),
        userId: restOwner.id
      }
    });
    createdRestaurantIds.push(restaurant.id);

    // Negative order total
    await expect(
      prisma.order.create({
        data: {
          customerId: customer.id,
          restaurantId: restaurant.id,
          status: OrderStatus.PLACED,
          total: new Prisma.Decimal("-10.00"),
          idempotencyKey: `${runPrefix}-neg-total`
        }
      })
    ).rejects.toThrow();

    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        status: OrderStatus.PLACED,
        total: new Prisma.Decimal("100.00"),
        idempotencyKey: `${runPrefix}-valid-for-checks`
      }
    });
    createdOrderIds.push(order.id);

    // Zero / invalid quantity
    await expect(
      prisma.orderItem.create({
        data: {
          orderId: order.id,
          productName: "Zero Item",
          quantity: 0,
          price: new Prisma.Decimal("10.00")
        }
      })
    ).rejects.toThrow();

    // Negative item price
    await expect(
      prisma.orderItem.create({
        data: {
          orderId: order.id,
          productName: "Negative Price Item",
          quantity: 1,
          price: new Prisma.Decimal("-5.00")
        }
      })
    ).rejects.toThrow();

    // Negative payment amount
    await expect(
      prisma.payment.create({
        data: {
          orderId: order.id,
          amount: new Prisma.Decimal("-1.00"),
          status: PaymentStatus.PENDING
        }
      })
    ).rejects.toThrow();
  });

  it("14. enforces unique webhook events", async () => {
    const eventId = `${runPrefix}-wh-event-1`;
    const event = await prisma.webhookEvent.create({
      data: {
        eventId,
        processedAt: new Date()
      }
    });
    createdWebhookEventIds.push(event.id);

    await expect(
      prisma.webhookEvent.create({
        data: {
          eventId
        }
      })
    ).rejects.toThrow();
  });
});
