import type { Client } from './client.js';
import type { Invoice } from './entries.js';
import { toId, type Reference } from './ids.js';

export interface InvoiceItemData {
  title: string;
  quantity: number;
  unitPrice: number;
  description?: string;
}

export interface NewInvoice {
  kind: 'revenue' | 'expense';
  contact: Reference;
  description: string;
  items: ReadonlyArray<InvoiceItemData>;
  pdf?: Blob;
  finalize?: boolean;
}

export class Invoices {
  constructor(private readonly client: Client) {}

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
  const cents = items.reduce(
    (sum, { quantity, unitPrice }) => sum + Math.round(quantity * unitPrice * 100),
    0,
  );
  return (cents / 100).toFixed(2);
}
