import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { setupPending } from './screens/onboarding/model';
import './ui/tokens.css';
import './ui/base.css';
import './ui/components.css';
import './screens/screens.css';

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

createRoot(container).render(
  <StrictMode>
    {/* M3-5: the first-run setup opens at every start until the user finishes it. */}
    <App initial={setupPending() ? { id: 'onboarding' } : { id: 'review' }} />
  </StrictMode>,
);
