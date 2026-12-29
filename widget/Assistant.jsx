import React, { useEffect, useRef, useState } from 'react';
import Chatbot, { ChatbotDisplayMode } from '@patternfly/chatbot/dist/dynamic/Chatbot';
import ChatbotToggle from '@patternfly/chatbot/dist/dynamic/ChatbotToggle';
import ChatbotHeader from '@patternfly/chatbot/dist/dynamic/ChatbotHeader';
import ChatbotContent from '@patternfly/chatbot/dist/dynamic/ChatbotContent';
import ChatbotFooter from '@patternfly/chatbot/dist/dynamic/ChatbotFooter';
import MessageBox from '@patternfly/chatbot/dist/dynamic/MessageBox';
import Message from '@patternfly/chatbot/dist/dynamic/Message';
import MessageBar from '@patternfly/chatbot/dist/dynamic/MessageBar';
import PlusIcon from '@patternfly/react-icons/dist/esm/icons/plus-icon';
import ExpandIcon from '@patternfly/react-icons/dist/esm/icons/expand-icon';
import CompressIcon from '@patternfly/react-icons/dist/esm/icons/compress-icon';
import TimesIcon from '@patternfly/react-icons/dist/esm/icons/times-icon';
import { Alert, AlertActionLink } from '@patternfly/react-core/dist/esm/components/Alert';
import { streamResponse, StreamWarning } from './responses.js';

export default function Assistant() {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [turns, setTurns] = useState([]);
  const [pending, setPending] = useState(false);
  const last = turns.at(-1);
  const announcement = pending ? 'Waiting for a reply.' : last?.alert || last?.reply || '';
  const previousResponseId = useRef(undefined);
  const launcher = useRef(null);
  const panel = useRef(null);
  const messageBox = useRef(null);
  const transcript = useRef(null);
  const following = useRef(true);
  const active = useRef(null);
  const displayMode = expanded ? ChatbotDisplayMode.fullscreen : ChatbotDisplayMode.default;

  useEffect(() => {
    if (open) panel.current.querySelector('textarea')?.focus();
  }, [open]);

  // A large delta can overflow the box without resizing the box itself.
  useEffect(() => {
    const box = messageBox.current;
    const observer = new ResizeObserver(() => {
      if (following.current) box.scrollTop = box.scrollHeight;
    });
    observer.observe(transcript.current);
    return () => observer.disconnect();
  }, []);

  function trackScroll({ currentTarget: box }) {
    following.current = box.scrollHeight - box.clientHeight - box.scrollTop <= 1;
  }

  function close() {
    setExpanded(false);
    setOpen(false);
    requestAnimationFrame(() => launcher.current?.focus());
  }

  function reset() {
    if (active.current) return;
    previousResponseId.current = undefined;
    following.current = true;
    setTurns([]);
    panel.current.querySelector('textarea')?.focus();
  }

  async function send(value, retry = false) {
    const prompt = String(value).trim();
    if (active.current || !prompt) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    const turn = { prompt, reply: '' };
    setTurns((history) => [...(retry ? history.slice(0, -1) : history), turn]);

    function update(changes) {
      setTurns((history) => [...history.slice(0, -1), { ...history.at(-1), ...changes }]);
    }

    try {
      const id = await streamResponse(prompt, previousResponseId.current, (reply) => {
        update({ reply });
      }, controller.signal);
      controller.signal.throwIfAborted();
      previousResponseId.current = id;
    } catch (error) {
      const stopped = controller.signal.aborted;
      const alert = stopped ? 'Reply stopped. Tools may already have run.' : error.message;
      update({ alert, variant: stopped || error instanceof StreamWarning ? 'warning' : 'danger' });
    } finally {
      active.current = null;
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
              <button type="button" aria-label="New conversation" title="New conversation" disabled={pending || !turns.length} onClick={reset}>
                <PlusIcon />
              </button>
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
            <MessageBox ref={messageBox} announcement={announcement} enableSmartScroll onScroll={trackScroll}>
              <div ref={transcript} className="assistant-transcript">
                {!turns.length && <p>How can I help with your workflow?</p>}
                {turns.map(({ prompt, reply, alert, variant }, index) => {
                  const latest = index === turns.length - 1;
                  const loading = latest && pending && !reply;
                  return (
                    <React.Fragment key={index}>
                      <Message name="You" role="user" content={prompt} isMarkdownDisabled />
                      {(loading || reply) && <Message name="WFNav" role="bot" content={reply} isLoading={loading} />}
                      {alert && (
                        <Alert isInline variant={variant} title={alert}
                          actionLinks={latest && !pending && (
                            <AlertActionLink onClick={() => send(prompt, true)}>Retry</AlertActionLink>
                          )}
                        />
                      )}
                    </React.Fragment>
                  );
                })}
              </div>
            </MessageBox>
          </ChatbotContent>
          <ChatbotFooter>
            <MessageBar
              displayMode={displayMode}
              onSendMessage={(value) => send(value)}
              hasStopButton={pending}
              handleStopButton={() => active.current?.abort()}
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
