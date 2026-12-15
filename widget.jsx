import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Chatbot, { ChatbotDisplayMode } from '@patternfly/chatbot/dist/dynamic/Chatbot';
import ChatbotToggle from '@patternfly/chatbot/dist/dynamic/ChatbotToggle';
import ChatbotHeader from '@patternfly/chatbot/dist/dynamic/ChatbotHeader';
import ChatbotContent from '@patternfly/chatbot/dist/dynamic/ChatbotContent';
import ChatbotFooter from '@patternfly/chatbot/dist/dynamic/ChatbotFooter';
import MessageBox from '@patternfly/chatbot/dist/dynamic/MessageBox';
import Message from '@patternfly/chatbot/dist/dynamic/Message';
import MessageBar from '@patternfly/chatbot/dist/dynamic/MessageBar';
import '@patternfly/react-core/dist/styles/base.css';
import '@patternfly/chatbot/dist/css/main.css';
import './widget.css';

const reply = 'I cannot do that yet.';

function Assistant() {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [messages, setMessages] = useState([]);
  const launcher = useRef(null);
  const panel = useRef(null);
  const end = useRef(null);
  const displayMode = expanded ? ChatbotDisplayMode.fullscreen : ChatbotDisplayMode.default;

  useEffect(() => {
    if (open) panel.current.querySelector('textarea')?.focus();
  }, [open]);

  useEffect(() => {
    if (open) end.current.scrollIntoView({ block: 'nearest' });
  }, [open, messages]);

  function close() {
    setExpanded(false);
    setOpen(false);
    requestAnimationFrame(() => launcher.current?.focus());
  }

  function send(value) {
    const content = String(value).trim();
    if (!content) return;
    setMessages((history) => [...history, { role: 'user', content }, { role: 'bot', content: reply }]);
  }

  return (
    <div onKeyDown={(event) => {
      if (open && event.key === 'Escape') {
        event.stopPropagation();
        close();
      }
    }}>
      <div hidden={!open} ref={panel}>
        <Chatbot displayMode={displayMode} className="assistant-panel" ariaLabel="Dashboard assistant">
          <ChatbotHeader>
            <div className="assistant-header">
              <strong>Dashboard assistant</strong>
              <button type="button" onClick={() => setExpanded(!expanded)}>
                {expanded ? 'Restore' : 'Maximize'}
              </button>
              <button type="button" onClick={close}>Close</button>
            </div>
          </ChatbotHeader>
          <ChatbotContent>
            <MessageBox announcement={messages.length ? `Reply ${messages.length / 2}. ${reply}` : ''}>
              {messages.map(({ role, content }, index) => (
                <Message key={index} name={role === 'user' ? 'You' : 'Assistant'} role={role} content={content} isMarkdownDisabled />
              ))}
              <div ref={end} />
            </MessageBox>
          </ChatbotContent>
          <ChatbotFooter>
            <MessageBar
              displayMode={displayMode}
              onSendMessage={send}
              hasAttachButton={false}
              hasMicrophoneButton={false}
              aria-label="Message the assistant"
            />
          </ChatbotFooter>
        </Chatbot>
      </div>
      <div hidden={expanded} className="assistant-launcher">
        <ChatbotToggle
          ref={launcher}
          isChatbotVisible={open}
          onToggleChatbot={() => open ? close() : setOpen(true)}
          toggleButtonLabel={open ? 'Close assistant chat' : 'Open assistant chat'}
        />
      </div>
    </div>
  );
}

const host = document.getElementById('assistant-root');
if (host && !host.shadowRoot) {
  const shadow = host.attachShadow({ mode: 'open' });
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = '/__assistant/assets/widget.css';
  const mount = document.createElement('div');
  stylesheet.addEventListener('load', () => createRoot(mount).render(<Assistant />), { once: true });
  shadow.append(stylesheet, mount);
}
