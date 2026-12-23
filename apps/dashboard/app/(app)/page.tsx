import { redirect } from 'next/navigation';
import { getActiveProfile } from '@/lib/profile/queries';

export const metadata = { title: 'Job Factory · Jobs Finder' };

export default async function FactoryPage({
  searchParams,
}: {
  searchParams: Promise<{ setup?: string }>;
}) {
  const { setup } = await searchParams;
  if (setup !== 'later' && (await getActiveProfile()) === null) {
    redirect('/welcome');
  }
  return null;
}
