import type { Metadata } from 'next';

const TITLE = 'Contribuer — Chemins communs';
const DESCRIPTION = 'Dépose tes traces GPX, FIT ou ton archive Strava / Garmin pour enrichir la carte commune.';

export const metadata: Metadata = {
  title: 'Contribuer',
  description: DESCRIPTION,
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
  },
  twitter: {
    title: TITLE,
    description: DESCRIPTION,
  },
};

export default function StravaLayout({ children }: { children: React.ReactNode }) {
  return children;
}
