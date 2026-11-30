// PR #180: install BEFORE anything reaches webext-bridge — its content entry
// connects at import time, and a dead context there kills the whole chunk.
import '../shared/bridge-connect-guard';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Onboarding } from './Onboarding';
import '../styles/globals.css';
import '../styles/theme.css';
import '../styles/tailwind.css';
import { ensureKivaraInter } from '../ui/fonts';

// Register the bundled Inter before the first paint; the system
// stack is the fallback while it loads.
void ensureKivaraInter();

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Onboarding />
  </React.StrictMode>,
);
