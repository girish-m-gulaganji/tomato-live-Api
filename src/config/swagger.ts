import swaggerJsdoc from "swagger-jsdoc";

const swaggerDefinition = {
  openapi: "3.0.3",
  info: {
    title: "Tomato Live API",
    version: "1.0.0",
    description:
      "Food delivery backend API with JWT authentication, role-based access control, order management & state machine, and PostgreSQL persistence."
  },
  servers: [
    {
      url: "/",
      description: "Current server"
    }
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description: "Provide the JWT access token returned by POST /api/auth/login"
      }
    },
    schemas: {
      PublicRole: {
        type: "string",
        enum: ["CUSTOMER", "RESTAURANT", "RIDER"]
      },
      UserRole: {
        type: "string",
        enum: ["CUSTOMER", "RESTAURANT", "RIDER", "ADMIN"]
      },
      OrderStatus: {
        type: "string",
        enum: ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED", "CANCELLED"]
      },
      RegisterRequest: {
        type: "object",
        required: ["name", "email", "password", "role"],
        additionalProperties: false,
        properties: {
          name: { type: "string", minLength: 2, maxLength: 100, example: "Alice Customer" },
          email: { type: "string", format: "email", example: "alice@example.com" },
          password: { type: "string", minLength: 8, maxLength: 128, format: "password", example: "StrongPass!123" },
          role: { $ref: "#/components/schemas/PublicRole" }
        }
      },
      LoginRequest: {
        type: "object",
        required: ["email", "password"],
        additionalProperties: false,
        properties: {
          email: { type: "string", format: "email", example: "alice@example.com" },
          password: { type: "string", format: "password", example: "StrongPass!123" }
        }
      },
      OrderItemInput: {
        type: "object",
        required: ["name", "quantity", "unitPrice"],
        additionalProperties: false,
        properties: {
          name: { type: "string", minLength: 1, maxLength: 150, example: "Tomato Rice" },
          quantity: { type: "integer", minimum: 1, maximum: 1000, example: 2 },
          unitPrice: {
            oneOf: [{ type: "number", minimum: 0 }, { type: "string", pattern: "^\\d+(?:\\.\\d{1,2})?$" }],
            example: 120
          }
        }
      },
      CreateOrderRequest: {
        type: "object",
        required: ["restaurantId", "items"],
        additionalProperties: false,
        properties: {
          restaurantId: { type: "string", format: "uuid" },
          deliveryLocation: {
            type: "object",
            required: ["lat", "lng"],
            additionalProperties: false,
            properties: {
              lat: { type: "number", minimum: -90, maximum: 90, example: 12.9352 },
              lng: { type: "number", minimum: -180, maximum: 180, example: 77.6245 }
            }
          },
          items: {
            type: "array",
            minItems: 1,
            maxItems: 100,
            items: { $ref: "#/components/schemas/OrderItemInput" }
          }
        },
        example: {
          restaurantId: "11111111-1111-4111-8111-111111111111",
          deliveryLocation: { lat: 12.9352, lng: 77.6245 },
          items: [
            { name: "Tomato Rice", quantity: 2, unitPrice: 120 },
            { name: "Curd Rice", quantity: 1, unitPrice: 80 }
          ]
        }
      },
      UpdateOrderStatusRequest: {
        type: "object",
        required: ["status"],
        additionalProperties: false,
        properties: {
          status: { $ref: "#/components/schemas/OrderStatus", example: "ACCEPTED" }
        }
      },
      UpdateRiderLocationRequest: {
        type: "object",
        required: ["lat", "lng"],
        additionalProperties: false,
        properties: {
          lat: { type: "number", minimum: -90, maximum: 90, example: 12.9716 },
          lng: { type: "number", minimum: -180, maximum: 180, example: 77.5946 }
        }
      },
      UpdateRiderLocationResponse: {
        type: "object",
        properties: {
          success: { type: "boolean", example: true },
          message: { type: "string", example: "Rider location updated successfully" },
          data: {
            type: "object",
            properties: {
              riderId: { type: "string", format: "uuid" },
              updatedAt: { type: "string", format: "date-time" },
              persistedToDb: { type: "boolean", example: true }
            }
          }
        }
      },
      RiderOffersResponse: {
        type: "object",
        properties: {
          offers: {
            type: "array",
            items: {
              type: "object",
              properties: {
                offer_id: { type: "string", format: "uuid" },
                order_id: { type: "string", format: "uuid" }
              }
            }
          }
        }
      },
      AcceptOfferResponse: {
        type: "object",
        properties: {
          success: { type: "boolean", example: true },
          message: { type: "string", example: "Offer accepted and order assigned" },
          data: {
            type: "object",
            properties: {
              offerId: { type: "string", format: "uuid" },
              orderId: { type: "string", format: "uuid" },
              riderId: { type: "string", format: "uuid" },
              status: { type: "string", example: "ACCEPTED" },
              activeLoad: { type: "integer", example: 1 },
              alreadyAccepted: { type: "boolean", example: false }
            }
          }
        }
      },
      RejectOfferResponse: {
        type: "object",
        properties: {
          success: { type: "boolean", example: true },
          message: { type: "string", example: "Offer rejected successfully" },
          data: {
            type: "object",
            properties: {
              offerId: { type: "string", format: "uuid" },
              orderId: { type: "string", format: "uuid" },
              riderId: { type: "string", format: "uuid" },
              status: { type: "string", example: "REJECTED" }
            }
          }
        }
      },
      PaymentWebhookRequest: {
        type: "object",
        required: ["id", "type", "data"],
        additionalProperties: false,
        properties: {
          id: { type: "string", example: "evt_payment_001" },
          type: { type: "string", enum: ["payment.succeeded"], example: "payment.succeeded" },
          data: {
            type: "object",
            required: ["order_id", "amount"],
            additionalProperties: false,
            properties: {
              order_id: { type: "string", format: "uuid" },
              amount: {
                oneOf: [{ type: "number", minimum: 0 }, { type: "string", pattern: "^\\d+(?:\\.\\d{1,2})?$" }],
                description: "Major currency units (matches Order.total Decimal(12,2))",
                example: 320
              }
            }
          }
        }
      },
      PaymentWebhookResponse: {
        type: "object",
        properties: {
          success: { type: "boolean", example: true },
          message: { type: "string", example: "Payment webhook processed successfully" },
          data: {
            type: "object",
            properties: {
              eventId: { type: "string", example: "evt_payment_001" },
              orderId: { type: "string", format: "uuid" },
              paymentStatus: { type: "string", example: "SUCCEEDED" },
              amount: { type: "string", example: "320.00" },
              duplicate: { type: "boolean", example: false }
            }
          }
        }
      },
      SupportAskRequest: {
        type: "object",
        required: ["order_id", "question"],
        additionalProperties: false,
        properties: {
          order_id: { type: "string", format: "uuid" },
          question: {
            type: "string",
            minLength: 2,
            maxLength: 500,
            example: "Where is my order?"
          }
        }
      },
      SupportAskResponse: {
        type: "object",
        properties: {
          order_id: { type: "string", format: "uuid" },
          answer: {
            type: "string",
            example: "Your order is on the way. The estimated arrival time is 12 minutes."
          },
          status: { $ref: "#/components/schemas/OrderStatus" },
          eta_minutes: { type: "integer", nullable: true, example: 12 },
          delay_reason: {
            type: "string",
            nullable: true,
            enum: [
              "PAYMENT_PENDING",
              "RESTAURANT_PREPARATION",
              "WAITING_FOR_RIDER",
              "RIDER_TRAVEL",
              "LOCATION_STALE",
              "UNKNOWN",
              null
            ]
          },
          source: {
            type: "string",
            enum: ["order_tracking", "ai_tool_calling", "deterministic_fallback"]
          }
        }
      },
      EvalActorsRequest: {
        type: "object",
        required: ["riders", "restaurants", "customers", "near"],
        additionalProperties: false,
        properties: {
          riders: { type: "integer", minimum: 1, maximum: 500, example: 100 },
          restaurants: { type: "integer", minimum: 1, maximum: 100, example: 10 },
          customers: { type: "integer", minimum: 1, maximum: 1000, example: 200 },
          near: {
            type: "object",
            required: ["lat", "lng"],
            additionalProperties: false,
            properties: {
              lat: { type: "number", minimum: -90, maximum: 90, example: 12.9716 },
              lng: { type: "number", minimum: -180, maximum: 180, example: 77.5946 }
            }
          },
          rider_capacity: { type: "integer", minimum: 1, maximum: 20, default: 2, example: 2 }
        }
      },
      OrderItem: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          productName: { type: "string", example: "Tomato Rice" },
          quantity: { type: "integer", example: 2 },
          price: { type: "string", example: "120.00" },
          createdAt: { type: "string", format: "date-time" }
        }
      },
      OrderStatusHistoryEntry: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          previousStatus: {
            nullable: true,
            allOf: [{ $ref: "#/components/schemas/OrderStatus" }]
          },
          newStatus: { $ref: "#/components/schemas/OrderStatus" },
          changedAt: { type: "string", format: "date-time" }
        }
      },
      Order: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          status: { $ref: "#/components/schemas/OrderStatus" },
          total: { type: "string", example: "320.00" },
          idempotencyKey: { type: "string", example: "ord-2026-0001" },
          customer: {
            type: "object",
            properties: {
              id: { type: "string", format: "uuid" },
              name: { type: "string" },
              email: { type: "string", format: "email" }
            }
          },
          restaurant: {
            type: "object",
            properties: {
              id: { type: "string", format: "uuid" },
              name: { type: "string" },
              latitude: { type: "string", example: "12.971599" },
              longitude: { type: "string", example: "77.594566" },
              isActive: { type: "boolean" }
            }
          },
          rider: {
            nullable: true,
            type: "object",
            properties: {
              id: { type: "string", format: "uuid" },
              name: { type: "string" },
              availabilityStatus: { type: "string", enum: ["AVAILABLE", "BUSY", "OFFLINE"] },
              latitude: { type: "string" },
              longitude: { type: "string" }
            }
          },
          items: {
            type: "array",
            items: { $ref: "#/components/schemas/OrderItem" }
          },
          statusHistory: {
            type: "array",
            items: { $ref: "#/components/schemas/OrderStatusHistoryEntry" }
          },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" }
        }
      },
      OrderResponse: {
        type: "object",
        properties: {
          success: { type: "boolean", example: true },
          message: { type: "string", example: "Order created successfully" },
          data: { $ref: "#/components/schemas/Order" }
        }
      },
      SafeUser: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          name: { type: "string" },
          email: { type: "string", format: "email" },
          role: { $ref: "#/components/schemas/UserRole" },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" }
        }
      },
      CurrentUser: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          name: { type: "string" },
          email: { type: "string", format: "email" },
          role: { $ref: "#/components/schemas/UserRole" }
        }
      },
      RegisterResponse: {
        type: "object",
        properties: {
          success: { type: "boolean", example: true },
          message: { type: "string", example: "User registered successfully" },
          data: {
            type: "object",
            properties: {
              user: { $ref: "#/components/schemas/SafeUser" },
              profileProvisioningRequired: {
                type: "boolean",
                description: "True for RESTAURANT and RIDER accounts until provisioned via a trusted flow."
              }
            }
          }
        }
      },
      LoginResponse: {
        type: "object",
        properties: {
          success: { type: "boolean", example: true },
          message: { type: "string", example: "Login successful" },
          data: {
            type: "object",
            properties: {
              accessToken: { type: "string" },
              expiresIn: { type: "string", example: "1h" },
              user: { $ref: "#/components/schemas/SafeUser" }
            }
          }
        }
      },
      CurrentUserResponse: {
        type: "object",
        properties: {
          success: { type: "boolean", example: true },
          message: { type: "string", example: "Authenticated user retrieved" },
          data: { $ref: "#/components/schemas/CurrentUser" }
        }
      },
      ErrorResponse: {
        type: "object",
        properties: {
          success: { type: "boolean", example: false },
          error: {
            type: "object",
            properties: {
              code: { type: "string", example: "VALIDATION_ERROR" },
              message: { type: "string", example: "Invalid request" },
              details: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    field: { type: "string" },
                    message: { type: "string" }
                  }
                }
              }
            }
          }
        }
      }
    }
  },
  paths: {
    "/api/health": {
      get: {
        tags: ["Health"],
        summary: "API liveness check",
        responses: {
          "200": { description: "API is running" }
        }
      }
    },
    "/api/health/ready": {
      get: {
        tags: ["Health"],
        summary: "API readiness check (PostgreSQL + Redis)",
        responses: {
          "200": { description: "Application, PostgreSQL, and Redis are ready" },
          "503": { description: "One or more dependencies (PostgreSQL or Redis) are disconnected" }
        }
      }
    },
    "/api/auth/register": {
      post: {
        tags: ["Auth"],
        summary: "Register a new user account",
        description:
          "Registers a CUSTOMER, RESTAURANT, or RIDER account. Public registration as ADMIN is forbidden. RESTAURANT and RIDER domain profiles are created only through a trusted provisioning flow.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/RegisterRequest" }
            }
          }
        },
        responses: {
          "201": {
            description: "User registered successfully",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/RegisterResponse" }
              }
            }
          },
          "400": {
            description: "Validation error (including disallowed roles or extra fields)",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "409": {
            description: "Email is already registered",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          }
        }
      }
    },
    "/api/auth/login": {
      post: {
        tags: ["Auth"],
        summary: "Authenticate and obtain a JWT access token",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/LoginRequest" }
            }
          }
        },
        responses: {
          "200": {
            description: "Login successful",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/LoginResponse" }
              }
            }
          },
          "400": {
            description: "Validation error",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "401": {
            description: "Invalid email or password",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          }
        }
      }
    },
    "/api/auth/me": {
      get: {
        tags: ["Auth"],
        summary: "Get the currently authenticated user",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": {
            description: "Authenticated user retrieved",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CurrentUserResponse" }
              }
            }
          },
          "401": {
            description: "Missing, malformed, invalid, or expired Bearer token",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "403": {
            description: "Insufficient permissions",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          }
        }
      }
    },
    "/api/restaurants": {
      get: {
        tags: ["Restaurants"],
        summary: "List active restaurants",
        description: "Returns active restaurants and their UUIDs for placing orders via POST /api/orders.",
        responses: {
          "200": {
            description: "Active restaurants retrieved",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", example: true },
                    message: { type: "string", example: "Active restaurants retrieved" },
                    data: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          id: { type: "string", format: "uuid" },
                          name: { type: "string", example: "Spice Garden" },
                          latitude: { type: "string", example: "12.971599" },
                          longitude: { type: "string", example: "77.594566" },
                          isActive: { type: "boolean", example: true }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    },
    "/api/orders": {
      post: {
        tags: ["Orders"],
        summary: "Create a new order (idempotent, CUSTOMER only)",
        description:
          "Creates an order in PLACED status inside a database transaction with server-computed Decimal total and initial status history. Repeating the same Idempotency-Key with the same body returns HTTP 200 with the original order; reusing the key with a different body returns HTTP 409.",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "Idempotency-Key",
            in: "header",
            required: true,
            schema: { type: "string", minLength: 1, maxLength: 255 },
            description: "Customer-scoped idempotency key for safe retries",
            example: "ord-retry-0001"
          }
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/CreateOrderRequest" }
            }
          }
        },
        responses: {
          "201": {
            description: "Order created successfully",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/OrderResponse" }
              }
            }
          },
          "200": {
            description: "Idempotent replay — original order returned",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/OrderResponse" }
              }
            }
          },
          "400": {
            description: "Validation error (missing Idempotency-Key, invalid items, or extra fields like total)",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "401": {
            description: "Missing or invalid Bearer token",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "403": {
            description: "Only CUSTOMER accounts can create orders",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "404": {
            description: "Restaurant not found or inactive",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "409": {
            description: "Idempotency-Key reused with a different request payload",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          }
        }
      }
    },
    "/api/orders/{id}": {
      get: {
        tags: ["Orders"],
        summary: "Retrieve an order by ID",
        description:
          "CUSTOMER sees own orders, RESTAURANT sees orders for its restaurant, RIDER sees assigned orders, ADMIN sees any order. Returns 404 when not found or not authorized to prevent information leakage.",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
            description: "Order UUID"
          }
        ],
        responses: {
          "200": {
            description: "Order retrieved successfully",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/OrderResponse" }
              }
            }
          },
          "400": {
            description: "Invalid order UUID",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "401": {
            description: "Missing or invalid Bearer token",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "404": {
            description: "Order not found or not accessible to the caller",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          }
        }
      }
    },
    "/api/orders/{id}/status": {
      post: {
        tags: ["Orders"],
        summary: "Transition an order status",
        description:
          "Enforces PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED (with role-scoped CANCELLED rules). Restaurants cannot ACCEPT until a payment record with status SUCCEEDED exists. Transitions are concurrency-safe and recorded in OrderStatusHistory inside one transaction.",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
            description: "Order UUID"
          }
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/UpdateOrderStatusRequest" }
            }
          }
        },
        responses: {
          "200": {
            description: "Order status updated successfully",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/OrderResponse" }
              }
            }
          },
          "400": {
            description: "Validation error",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "401": {
            description: "Missing or invalid Bearer token",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "403": {
            description: "Role is not permitted to perform the requested status transition",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "404": {
            description: "Order not found or not accessible to the caller",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "409": {
            description: "Invalid/backward transition, unpaid order acceptance, or concurrent update conflict",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          }
        }
      }
    },
    "/api/orders/{id}/track": {
      get: {
        tags: ["Tracking"],
        summary: "Stream real-time order tracking updates via Server-Sent Events (SSE)",
        description:
          "Sends `tracking.snapshot` immediately, then streams `rider.assigned`, `rider.location`, `order.status`, and `tracking.completed` events over Redis Pub/Sub channel `order:{orderId}:tracking`. Heartbeat comment sent every 15s. Authenticate strictly with `Authorization: Bearer <token>` (never query params). For browsers, use fetch-based SSE.",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
            description: "Order UUID"
          }
        ],
        responses: {
          "200": {
            description: "SSE stream opened (`text/event-stream`)",
            content: {
              "text/event-stream": {
                schema: { type: "string" }
              }
            }
          },
          "401": {
            description: "Missing or invalid Bearer token",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "404": {
            description: "Order not found or not accessible to the caller",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          }
        }
      }
    },
    "/api/riders/{id}/location": {
      post: {
        tags: ["Riders"],
        summary: "Update a rider's live location (Redis GEO)",
        description:
          "Ingests high-frequency rider GPS coordinates into Redis GEO index `riders:locations` with a server-side timestamp. RIDER may update only their own profile; ADMIN may update any rider profile. Periodically syncs coordinates and `lastLocationAt` to PostgreSQL to avoid write amplification. Client-supplied `activeLoad`, `availabilityStatus`, or timestamps are rejected.",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
            description: "Rider profile UUID"
          }
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/UpdateRiderLocationRequest" }
            }
          }
        },
        responses: {
          "200": {
            description: "Rider location updated successfully",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/UpdateRiderLocationResponse" }
              }
            }
          },
          "400": {
            description: "Invalid rider UUID, out-of-range lat/lng, or disallowed extra fields",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "401": {
            description: "Missing or invalid Bearer token",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "403": {
            description: "Caller is not the rider owner (or ADMIN), or role is not permitted",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          },
          "404": {
            description: "Rider profile not found",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ErrorResponse" }
              }
            }
          }
        }
      }
    },
    "/api/riders/{id}/offers": {
      get: {
        tags: ["Dispatch"],
        summary: "Get pending, unexpired dispatch offers for a rider",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
            description: "Rider profile UUID"
          }
        ],
        responses: {
          "200": {
            description: "Pending unexpired offers",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/RiderOffersResponse" }
              }
            }
          },
          "401": {
            description: "Missing or invalid Bearer token",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "403": {
            description: "RIDER role required and caller must own the rider profile",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "404": {
            description: "Rider profile not found",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          }
        }
      }
    },
    "/api/riders/{id}/offers/{offerId}/accept": {
      post: {
        tags: ["Dispatch"],
        summary: "Accept a dispatch offer (atomic, concurrency-safe)",
        description:
          "Atomically locks Order, Rider, and DispatchOffer in PostgreSQL, assigns riderId, increments activeLoad, cancels competing offers, and records assignment history. Repeated acceptance by the same rider is idempotent and does not increment activeLoad twice.",
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "offerId", in: "path", required: true, schema: { type: "string", format: "uuid" } }
        ],
        responses: {
          "200": {
            description: "Offer accepted and order assigned (or already accepted)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/AcceptOfferResponse" } } }
          },
          "401": {
            description: "Missing or invalid Bearer token",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "403": {
            description: "RIDER role required and caller must own the rider profile",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "404": {
            description: "Rider or offer not found",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "409": {
            description: "Offer expired, already assigned, rider offline, or capacity full",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          }
        }
      }
    },
    "/api/riders/{id}/offers/{offerId}/reject": {
      post: {
        tags: ["Dispatch"],
        summary: "Reject a pending dispatch offer and trigger re-dispatch",
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "offerId", in: "path", required: true, schema: { type: "string", format: "uuid" } }
        ],
        responses: {
          "200": {
            description: "Offer rejected and next eligible rider dispatch scheduled",
            content: { "application/json": { schema: { $ref: "#/components/schemas/RejectOfferResponse" } } }
          },
          "401": {
            description: "Missing or invalid Bearer token",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "403": {
            description: "RIDER role required and caller must own the rider profile",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "404": {
            description: "Rider or offer not found",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "409": {
            description: "Offer is no longer pending or already expired",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          }
        }
      }
    },
    "/api/payments/webhook": {
      post: {
        tags: ["Payments"],
        summary: "Process signed payment provider webhook (HMAC-SHA256, idempotent)",
        description:
          "Verifies `X-Signature: t=<unix_seconds>,v1=<hex>` using `HMAC-SHA256(PAYMENT_WEBHOOK_SECRET, timestamp + '.' + rawBody)` with timing-safe comparison and replay tolerance (`PAYMENT_WEBHOOK_TOLERANCE_SECONDS`, default 300s). `data.amount` uses major currency units matching `Order.total`. Does not auto-accept the order; restaurant must explicitly transition `PLACED → ACCEPTED`. Duplicate events return HTTP 200 with `duplicate: true`; conflicting payloads with the same event ID return HTTP 409.",
        parameters: [
          {
            name: "X-Signature",
            in: "header",
            required: true,
            schema: { type: "string" },
            description: "HMAC-SHA256 signature header: t=<unix_seconds>,v1=<hex_signature>",
            example: "t=1766671200,v1=<64-hex-chars>"
          }
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/PaymentWebhookRequest" }
            }
          }
        },
        responses: {
          "200": {
            description: "Payment webhook processed (or idempotent duplicate)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/PaymentWebhookResponse" } } }
          },
          "400": {
            description: "Invalid payload, unsupported event type, or amount mismatch",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "401": {
            description: "Missing, malformed, invalid, or expired X-Signature",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "404": {
            description: "Order not found",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "409": {
            description: "Conflicting duplicate event payload, cancelled order, or already-paid order",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          }
        }
      }
    },
    "/api/support/ask": {
      post: {
        tags: ["Support"],
        summary: "Ask AI customer support about your order (read-only tool calling)",
        description:
          "CUSTOMER only (own orders). Uses an abstracted AI provider (`AI_PROVIDER=openai|gemini|none`, `AI_API_KEY`, `AI_MODEL`, `AI_TIMEOUT_MS`) with three read-only tools strictly bound to the authenticated customer ID (`get_order_details`, `get_rider_tracking`, `get_delay_information`). Gracefully falls back to deterministic answers from real order/tracking data when the provider is unconfigured, times out, or fails. Structured fields (`status`, `eta_minutes`, `delay_reason`) are always grounded in PostgreSQL/Redis rather than raw model output.",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/SupportAskRequest" }
            }
          }
        },
        responses: {
          "200": {
            description: "Support answer grounded in live order and tracking data",
            content: { "application/json": { schema: { $ref: "#/components/schemas/SupportAskResponse" } } }
          },
          "400": {
            description: "Validation error (invalid UUID, question length, or extra fields)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "401": {
            description: "Missing or invalid Bearer token",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "403": {
            description: "Only CUSTOMER accounts can access support",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "404": {
            description: "Order not found or does not belong to the authenticated customer",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "429": {
            description: "Rate limit exceeded (20 requests/minute per customer)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          }
        }
      }
    },
    "/api/eval/actors": {
      post: {
        tags: ["Eval"],
        summary: "Generate evaluation actors with JWT tokens (EVAL_ENABLED=true only)",
        description:
          "Returns HTTP 404 when EVAL_ENABLED is false (default). Provisions unique riders, restaurants, and customers near the supplied coordinates with valid JWT access tokens.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/EvalActorsRequest" }
            }
          }
        },
        responses: {
          "200": {
            description: "Actors created with valid JWTs"
          },
          "400": {
            description: "Invalid actor counts or coordinates",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          },
          "404": {
            description: "Evaluation endpoints are disabled (EVAL_ENABLED=false)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } }
          }
        }
      }
    }
  }
};

export const openApiSpec = swaggerJsdoc({
  definition: swaggerDefinition,
  apis: []
});
