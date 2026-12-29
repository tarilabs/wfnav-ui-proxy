import React from 'react';
import { Modal, ModalHeader, ModalBody } from '@patternfly/react-core/dist/esm/components/Modal';
import { preview } from './session.js';

export default function Diagnostics({ target, model, stats, session, onClose }) {
  return (
    <Modal isOpen variant="small" appendTo={target} onClose={onClose} hasAnimations={false}
      backdropClassName="assistant-backdrop" aria-labelledby="assistant-diagnostics-title">
      <ModalHeader title="Chat diagnostics" labelId="assistant-diagnostics-title" />
      <ModalBody>
        <dl className="assistant-stats">
          <dt>{stats.model ? 'Reported model' : 'Requested model'}</dt><dd>{model}</dd>
          <dt>Connection</dt><dd>{preview ? 'Local preview' : 'Dashboard'}</dd>
          <dt>Session</dt><dd>{preview ? 'CLI login checked on send' : session}</dd>
          <dt>Latest request</dt><dd>{stats.outcome || 'No requests yet'}</dd>
          {stats.http > 0 && <><dt>HTTP status</dt><dd>{stats.http}</dd></>}
          {stats.first != null && <><dt>First text</dt><dd>{stats.first} ms</dd></>}
          {stats.duration != null && <><dt>Total time</dt><dd>{stats.duration} ms</dd></>}
          {stats.tokens != null && <><dt>Total tokens</dt><dd>{stats.tokens}</dd></>}
        </dl>
      </ModalBody>
    </Modal>
  );
}
