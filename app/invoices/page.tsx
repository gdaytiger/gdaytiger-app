import { redirect } from 'next/navigation';

// Invoices now live in the Suppliers widget on the dashboard (Invoices tab).
// Kept so old links / home-screen shortcuts still land in the right place.
export default function InvoicesPage() {
  redirect('/?open=invoices');
}
