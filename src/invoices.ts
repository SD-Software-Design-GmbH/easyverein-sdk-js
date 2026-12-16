import type { Client } from './client.js';
import type { Invoice } from './entries.js';
import { toId, type Reference } from './ids.js';

export interface InvoiceItemData {
  title: string;
  quantity: number;
  /** Price of one piece in euros. */
  unitPrice: number;
  description?: string;
}

export interface NewInvoice {
  /** `revenue` for an invoice to somebody, `expense` for one you received. */
  kind: 'revenue' | 'expense';
  /** The contact the invoice belongs to, not the member. */
  contact: Reference;
  description: string;
  items: ReadonlyArray<InvoiceItemData>;
  pdf?: Blob;
  /** Finishes the invoice. It then gets its number and can no longer be changed. Without it, it stays a draft. */
  finalize?: boolean;
}

export class Invoices {
  constructor(private readonly client: Client) {}

  /** Creates an invoice with items, calculates the total and attaches the PDF. */
  async create({ kind, contact, description, items, pdf, finalize }: NewInvoice): Promise<Invoice> {
    const draft = await this.client.request<Invoice>('POST', 'invoice/create-invoice', {
      body: {
        kind,
        related_address: toId(contact),
        description,
        invoice_items: items.map(({ unitPrice, ...item }) => ({ ...item, unit_price: unitPrice })),
        total_price: total(items),
        is_draft: true,
      },
    });
    if (pdf) await this.client.upload('invoice', draft, 'path', pdf, 'invoice.pdf');
    return finalize
      ? this.client.update('invoice', draft, { is_draft: false })
      : this.client.get('invoice', draft);
  }
}

function total(items: NewInvoice['items']): string {
  const sum = items.reduce((subtotal, { quantity, unitPrice }) => subtotal + quantity * unitPrice, 0);
  return (Math.round((sum + Number.EPSILON) * 100) / 100).toFixed(2);
}
