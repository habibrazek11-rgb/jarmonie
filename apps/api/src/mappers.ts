import type { Category, Product, Sale, SaleClub, SaleLine, ShopSettings, StockMovement } from '@jarmonie/shared';

type Row = Record<string, any>;

export const PRODUCT_SELECT = `
  SELECT p.*, c.name AS category_name, c.color AS category_color,
    (SELECT coalesce(json_agg(json_build_object('categoryId', pc.category_id, 'name', k.name, 'unit', k.unit, 'quantity', pc.quantity, 'drawn', pc.drawn) ORDER BY pc.position, pc.category_id), '[]')
     FROM product_categories pc JOIN categories k ON k.id = pc.category_id WHERE pc.product_id = p.id) AS links
  FROM products p LEFT JOIN categories c ON c.id = p.category_id`;

export function rowToProduct(r: Row): Product {
  return {
    id: r.id,
    sku: r.sku,
    barcode: r.barcode,
    name: r.name,
    variant: r.variant,
    family: r.family ?? null,
    categories: r.links,
    categoryId: r.category_id,
    categoryName: r.category_name ?? null,
    categoryColor: r.category_color ?? null,
    price: r.price_millimes,
    purchasePrice: r.purchase_price_millimes ?? null,
    purchaseDiscount: r.purchase_discount_millimes ?? 0,
    stock: r.stock,
    unit: r.unit,
    unitQuantity: r.unit_quantity,
    trackStock: r.track_stock,
    drawOnStock: r.draw_on_stock,
    lowStockThreshold: r.low_stock_threshold,
    imageUrl: r.image_url,
    active: r.active,
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export function rowToCategory(r: Row): Category {
  return {
    id: r.id,
    name: r.name,
    sortOrder: r.sort_order,
    color: r.color,
    imageUrl: r.image_url ?? null,
    active: r.active,
    unit: r.unit,
    stock: r.stock,
    lowStockThreshold: r.low_stock_threshold,
    smallestUse: r.smallest_use ?? null,
    productCount: Number(r.product_count ?? 0),
  };
}

export function rowToSale(r: Row, lines: Row[], returns: Row[], club: SaleClub | null): Sale {
  return {
    id: r.id,
    ticketNumber: r.ticket_number,
    idempotencyKey: r.idempotency_key,
    createdAt: new Date(r.created_at).toISOString(),
    cashier: { id: r.cashier_id, displayName: r.cashier_name },
    lines: lines.map(
      (l): SaleLine => ({
        id: l.id,
        productId: l.product_id,
        name: l.name,
        variant: l.variant,
        sku: l.sku,
        unitPrice: l.unit_price_millimes,
        quantity: l.quantity,
        returned: l.returned_quantity,
        lineTotal: l.line_total_millimes,
      }),
    ),
    subtotal: r.subtotal_millimes,
    discount: r.discount_millimes,
    discountLabel: r.discount_label,
    total: r.total_millimes,
    payment: {
      method: r.payment_method,
      cashReceived: r.cash_received_millimes,
      change: r.change_millimes,
      cardReference: r.card_reference,
    },
    refunded: r.refunded_millimes,
    returnedValue: r.returned_millimes,
    returns: returns.map((x) => ({
      id: x.id, returnNumber: x.return_number, createdAt: new Date(x.created_at).toISOString(), userName: x.user_name,
      method: x.method, amount: x.amount_millimes, restocked: x.restocked, reason: x.reason, lines: x.lines,
    })),
    club,
  };
}

export function rowToMovement(r: Row): StockMovement {
  return {
    id: r.id,
    productId: r.product_id,
    categoryId: r.category_id,
    productName: r.category_id ? `Matière première ${r.movement_category}` : [r.product_name, r.product_variant].filter(Boolean).join(' — '),
    delta: r.delta,
    unit: r.unit,
    reason: r.reason,
    saleTicket: r.ticket_number ?? null,
    userName: r.user_name ?? null,
    note: r.note,
    unitCost: r.unit_cost_millimes ?? null,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

/** Prix d'achat et coûts : visibles seulement des comptes qui gèrent le catalogue. */
export function hideCosts<T extends Product | StockMovement>(x: T, show: boolean): T {
  if (show) return x;
  return 'purchasePrice' in x ? { ...x, purchasePrice: null, purchaseDiscount: 0 } : { ...x, unitCost: null };
}

export const DEFAULT_SETTINGS: ShopSettings = {
  shopName: "Jar'Monie",
  addressLines: ['Tunisie'],
  phone: '',
  taxId: '',
  ticketFooter: "Merci de votre visite — L'harmonie du goût préservée",
  cashierMaxDiscountPercent: 10,
  couponPercent: 10,
};
