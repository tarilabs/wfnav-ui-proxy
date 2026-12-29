import React from 'react';
import { createRoot } from 'react-dom/client';
import Assistant from './Assistant.jsx';
import '@patternfly/react-core/dist/styles/base.css';
import '@patternfly/chatbot/dist/css/main.css';
import './widget.css';

export function mountChat(mount) {
  createRoot(mount).render(<Assistant />);
}
