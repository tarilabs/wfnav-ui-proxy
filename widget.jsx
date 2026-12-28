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
import ExpandIcon from '@patternfly/react-icons/dist/esm/icons/expand-icon';
import CompressIcon from '@patternfly/react-icons/dist/esm/icons/compress-icon';
import TimesIcon from '@patternfly/react-icons/dist/esm/icons/times-icon';
import '@patternfly/react-core/dist/styles/base.css';
import '@patternfly/chatbot/dist/css/main.css';
import './widget.css';
import { streamResponse } from './responses.js';

function Assistant() {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [messages, setMessages] = useState([]);
  const [pending, setPending] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const previousResponseId = useRef(undefined);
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

  async function send(value) {
    const content = String(value).trim();
    if (pending || !content) return;
    setPending(true);
    setAnnouncement('Waiting for a reply.');
    setMessages((history) => [...history, { role: 'user', content }]);
    let reply = '';
    let botAdded = false;

    function updateReply(text) {
      if (botAdded) {
        setMessages((history) => [...history.slice(0, -1), { role: 'bot', content: text }]);
      } else {
        botAdded = true;
        setMessages((history) => [...history, { role: 'bot', content: text }]);
      }
    }

    try {
      previousResponseId.current = await streamResponse(content, previousResponseId.current, (delta) => {
        reply += delta;
        updateReply(reply);
      });
      updateReply(reply || 'Lightspeed returned no text.');
      setAnnouncement(reply || 'Lightspeed returned no text.');
    } catch (error) {
      updateReply(reply ? `${reply}\n\n${error.message}` : error.message);
      setAnnouncement(error.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <div onKeyDown={(event) => {
      if (open && event.key === 'Escape') {
        event.stopPropagation();
        close();
      }
    }}>
      <div hidden={!open} ref={panel}>
        <Chatbot displayMode={displayMode} className="assistant-panel" ariaLabel="WFNav (demo)">
          <ChatbotHeader>
            <div className="assistant-header">
              <strong>WFNav (demo)</strong>
              <button type="button" aria-label={expanded ? 'Restore' : 'Maximize'} title={expanded ? 'Restore' : 'Maximize'} onClick={() => setExpanded(!expanded)}>
                {expanded ? <CompressIcon /> : <ExpandIcon />}
              </button>
              <button type="button" aria-label="Close" title="Close" onClick={close}><TimesIcon /></button>
            </div>
          </ChatbotHeader>
          <div className="assistant-notice">
            WFNav demo UI, not product. You are interacting with an AI system, AI-generated information may be inaccurate or incomplete. Verify advice and details.
          </div>
          <ChatbotContent>
            <MessageBox announcement={announcement}>
              {messages.map(({ role, content }, index) => (
                <Message key={index} name={role === 'user' ? 'You' : 'WFNav'} role={role} content={content} isMarkdownDisabled={role === 'user'} />
              ))}
              <div ref={end} />
            </MessageBox>
          </ChatbotContent>
          <ChatbotFooter>
            <MessageBar
              displayMode={displayMode}
              onSendMessage={send}
              isSendButtonDisabled={pending}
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
