process.env.MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/skillora_test";
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test_access_secret_key_123456";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "test_refresh_secret_key_123456";

const Counter = require("../models/Counter");
const Client = require("../models/Client");
const User = require("../models/User");
const Invoice = require("../models/Invoice");
const invoiceService = require("../services/invoice.service");

describe("Upgrade 5B: Invoice Server-Side Calculations", () => {
  const ownerId = "64b000000000000000000011";
  const clientId = "64b000000000000000000022";

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("computes lineItems, subtotal, taxAmount, discount, and total server-side", async () => {
    jest.spyOn(Counter, "findOneAndUpdate").mockResolvedValue({ seq: 7 });
    jest.spyOn(Client, "findById").mockReturnValue({
      select: jest.fn().mockResolvedValue({ email: "client@example.com", name: "Acme" }),
    });
    jest.spyOn(User, "findOne").mockReturnValue({
      select: jest.fn().mockResolvedValue(null),
    });
    const clientStatsSpy = jest.spyOn(Client, "findByIdAndUpdate").mockResolvedValue({});
    const createSpy = jest.spyOn(Invoice, "create").mockImplementation(async (doc) => doc);

    const invoice = await invoiceService.createInvoice(ownerId, {
      clientId,
      status: "draft",
      taxRate: 18,
      discount: 50,
      // Attempted tampered client totals should be overridden
      subtotal: 1,
      total: 1,
      lineItems: [
        { description: "UI Design", quantity: 2, rate: 500 },
        { description: "Backend API", quantity: 3, rate: 250.5 },
      ],
    });

    expect(invoice.invoiceNumber).toMatch(/^INV-\d{6}-0007$/);
    expect(invoice.lineItems[0].amount).toBe(1000);
    expect(invoice.lineItems[1].amount).toBe(751.5);
    expect(invoice.subtotal).toBe(1751.5);
    expect(invoice.taxAmount).toBe(315.27);
    expect(invoice.total).toBe(2016.77);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(clientStatsSpy).toHaveBeenCalledWith(clientId, {
      $inc: { "stats.totalInvoiced": 2016.77 },
    });
  });
});
