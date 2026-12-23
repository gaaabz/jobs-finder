import Link from 'next/link';
import { Button } from '@/components/ui/button';

export default function NotFound() {
  return (
    <div className="mx-auto max-w-[72ch] py-10">
      <h1 className="text-xl font-semibold tracking-tight">There is no page here</h1>
      <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
        The address does not match any section of the dashboard.
      </p>
      <Button asChild variant="outline" size="sm" className="mt-6">
        <Link href="/">Go to the factory</Link>
      </Button>
    </div>
  );
}
