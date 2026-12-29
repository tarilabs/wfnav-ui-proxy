import React, { useEffect, useRef, useState } from 'react';
import Chatbot, { ChatbotDisplayMode } from '@patternfly/chatbot/dist/dynamic/Chatbot';
import ChatbotToggle from '@patternfly/chatbot/dist/dynamic/ChatbotToggle';
import ChatbotHeader from '@patternfly/chatbot/dist/dynamic/ChatbotHeader';
import ChatbotContent from '@patternfly/chatbot/dist/dynamic/ChatbotContent';
import ChatbotFooter from '@patternfly/chatbot/dist/dynamic/ChatbotFooter';
import MessageBox from '@patternfly/chatbot/dist/dynamic/MessageBox';
import Message from '@patternfly/chatbot/dist/dynamic/Message';
import MessageBar from '@patternfly/chatbot/dist/dynamic/MessageBar';
import CompassIcon from '@patternfly/react-icons/dist/esm/icons/compass-icon';
import { Button } from '@patternfly/react-core/dist/esm/components/Button';
import PlusIcon from '@patternfly/react-icons/dist/esm/icons/plus-icon';
import ExpandIcon from '@patternfly/react-icons/dist/esm/icons/expand-icon';
import CompressIcon from '@patternfly/react-icons/dist/esm/icons/compress-icon';
import TimesIcon from '@patternfly/react-icons/dist/esm/icons/times-icon';
import { Alert, AlertActionLink } from '@patternfly/react-core/dist/esm/components/Alert';
import { streamResponse, StreamWarning } from './responses.js';
import { SessionError, useSession } from './session.js';

const starter = 'Which data science projects are available?';

function SessionNotice({ state, check }) {
  if (state === 'valid') return null;
  if (state === 'checking') return <div role="status">Checking dashboard session…</div>;
  const expired = state === 'expired';
  const title = expired ? 'Session expired. Sign in to continue.' :
    state === 'denied' ? 'Dashboard access denied. Check your permissions.' :
      'Cannot verify your dashboard session right now.';
  return (
    <Alert isInline variant={state === 'unavailable' ? 'warning' : 'danger'} title={title}
      actionLinks={<>
        {expired && <a href="/" target="_blank" rel="noopener noreferrer">Sign in to dashboard</a>}
        <AlertActionLink onClick={check}>Recheck session</AlertActionLink>
      </>}
    />
  );
}

export default function Assistant() {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [turns, setTurns] = useState([]);
  const [pending, setPending] = useState(false);
  const session = useSession(open);
  const blocked = session.state !== 'valid';
  const last = turns.at(-1);
  const announcement = pending ? 'Waiting for a reply.' : last?.reply || '';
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

  useEffect(() => {
    if (!expanded) return;
    // Keep the host's own overflow rules intact, including changes while open.
    const lock = new CSSStyleSheet();
    lock.replaceSync('html, body { overflow: hidden !important }');
    document.adoptedStyleSheets.push(lock);
    return () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(sheet => sheet !== lock);
    };
  }, [expanded]);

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
    if (active.current || blocked || !prompt) return;
    panel.current.querySelector('textarea')?.focus();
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
      if (!stopped && error instanceof SessionError) session.pause(error.state);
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
        if (expanded) setExpanded(false);
        else close();
      }
    }}>
      <div hidden={!open} ref={panel}>
        <Chatbot displayMode={displayMode} className="assistant-panel" ariaLabel="Workflow Navigator (demo)">
          <ChatbotHeader>
            <div className="assistant-header">
              <CompassIcon aria-hidden="true" />
              <strong>Workflow Navigator</strong>
              <button type="button" aria-label="New conversation" title="New conversation" disabled={pending || !turns.length} onClick={reset}>
                <PlusIcon />
              </button>
              <button type="button" aria-label={expanded ? 'Restore' : 'Maximize'} title={expanded ? 'Restore' : 'Maximize'} onClick={() => setExpanded(!expanded)}>
                {expanded ? <CompressIcon /> : <ExpandIcon />}
              </button>
              <button type="button" aria-label="Close" title="Close" onClick={close}><TimesIcon /></button>
            </div>
            <p className="assistant-notice" role="note" aria-label="AI disclaimer">
              <strong>Demo provisional UI</strong>, not Product · AI answers may be inaccurate or incomplete. Verify important details.
            </p>
          </ChatbotHeader>
          <ChatbotContent>
            <MessageBox ref={messageBox} announcement={announcement} enableSmartScroll onScroll={trackScroll}>
              <div ref={transcript} className="assistant-transcript">
                {!turns.length && (
                  <div className="assistant-welcome">
                    <CompassIcon aria-hidden="true" />
                    <h2>Where shall we go?</h2>
                    <p>I can help you explore your projects and workflows in OpenShift AI.</p>
                    <Button variant="secondary" isDisabled={blocked} onClick={() => send(starter)}>
                      {starter}
                    </Button>
                  </div>
                )}
                {turns.map(({ prompt, reply, alert, variant }, index) => {
                  const latest = index === turns.length - 1;
                  const loading = latest && pending && !reply;
                  return (
                    <React.Fragment key={index}>
                      <Message name="You" role="user" content={prompt} isMarkdownDisabled />
                      {(loading || reply) && <Message name="Workflow Navigator" isLiveRegion={false} role="bot" content={reply} isLoading={loading} />}
                      {alert && (
                        <Alert isInline variant={variant} title={alert}
                          actionLinks={latest && !pending && !blocked && (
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
          <ChatbotFooter isCompact>
            <SessionNotice state={session.state} check={session.check} />
            <MessageBar
              isCompact
              displayMode={displayMode}
              onSendMessage={(value) => send(value)}
              hasStopButton={pending}
              handleStopButton={() => active.current?.abort()}
              isSendButtonDisabled={pending || blocked}
              hasAttachButton={false}
              hasMicrophoneButton={false}
              aria-label="Message the assistant"
              aria-describedby="assistant-hint"
            />
            <div id="assistant-hint">Enter to send · Shift+Enter for a new line</div>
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
