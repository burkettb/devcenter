import { useEffect, useRef, useState } from "react";
import { answerQuestion } from "../lib/api";
import { Alert } from "../slate/feedback/Alert";
import { noneOfThese, type Question } from "../types";

function fileUrl(name: string) {
  return `/api/question-file?name=${encodeURIComponent(name)}`;
}

function Media({ file, caption }: { file: string; caption?: string }) {
  if (/\.mp4$/i.test(file)) {
    return <video src={fileUrl(file)} aria-label={caption} controls muted loop playsInline preload="metadata" />;
  }
  return <img src={fileUrl(file)} alt={caption ?? ""} />;
}

function Card({ item, note, busy, onNote, onAnswer }: {
  item: Question;
  note: string;
  busy: boolean;
  onNote: (note: string) => void;
  onAnswer: (choice: string, note: string) => void;
}) {
  const pictures = item.options.some((option) => option.media);
  return (
    <div className="dc-question-body">
      {item.because && <p>{item.because}</p>}
      {item.media.length > 0 && <div className="dc-question-media" data-pair={item.media.length === 2 || undefined}>
        {item.media.map(({ file, caption }) => <figure key={file}>
          {/\.mp4$/i.test(file) ? <Media file={file} caption={caption} /> :
            <a href={fileUrl(file)} target="_blank" rel="noreferrer"><Media file={file} caption={caption} /></a>}
          {caption && <figcaption>{caption}</figcaption>}
        </figure>)}
      </div>}
      {item.draft && <div className="dc-question-draft" tabIndex={0} role="region" aria-label="Draft">{item.draft}</div>}
      <label className="dc-question-note">
        <span>Note for the agent, optional</span>
        <textarea rows={item.draft ? 3 : 1} value={note} onChange={(event) => onNote(event.target.value)} />
      </label>
      <div className="dc-question-options" data-pictures={pictures || undefined} role="group" aria-label="Answers">
        {item.options.map(({ label, detail, media }) => <div key={label} className="dc-question-option">
          {media && <Media file={media} caption={label} />}
          <button type="button" disabled={busy} aria-pressed={item.answer?.choice === label} onClick={() => onAnswer(label, note)}>
            <strong>{label}</strong>
            {item.pick === label && <span className="dc-question-pick">Suggested</span>}
            {detail && <span>{detail}</span>}
          </button>
        </div>)}
      </div>
      <div className="dc-meta dc-question-foot">
        <button type="button" className="dc-link" disabled={busy || !note.trim()} onClick={() => onAnswer(noneOfThese, note)}
          title={note.trim() ? undefined : "Write a note first"}>{noneOfThese}, use my note</button>
        {item.checked && <span>{item.checked}</span>}
        {item.link && <a className="dc-link" href={item.link}>Talk it through in T3 ↗</a>}
      </div>
    </div>
  );
}

/** One open question at a time. Answering saves it and opens the next. */
export function Questions({ questions, onChange }: {
  questions: Question[];
  onChange: (questions: Question[]) => void;
}) {
  const [open, setOpen] = useState<string | undefined>(() => questions.find((item) => !item.answer)?.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  // Unsaved notes live here because a closed question's card unmounts.
  const [notes, setNotes] = useState<Record<string, string | undefined>>({});
  const heading = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  const left = questions.filter((item) => !item.answer).length;

  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest" });
  }, [open]);

  async function save(item: Question, choice?: string, note?: string) {
    setBusy(true);
    setError("");
    try {
      const next = await answerQuestion(item.id, choice, note);
      onChange(next);
      moved.current = true;
      // A saved note now comes from the answer. Undo hands it back as unsaved text.
      setNotes((current) => ({ ...current, [item.id]: choice ? undefined : item.answer?.note }));
      if (choice) {
        const index = next.findIndex(({ id }) => id === item.id);
        const following = [...next.slice(index + 1), ...next.slice(0, index)].find(({ answer }) => !answer);
        setStatus(`Saved: ${choice}.`);
        setOpen(following?.id);
      } else {
        setStatus("Answer removed.");
        setOpen(item.id);
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The answer could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="dc-questions" aria-labelledby="questions-title">
      <header>
        <h1 id="questions-title">{left ? "Your call" : "All answered"}</h1>
        {left > 0 && <span>{left} of {questions.length} left</span>}
      </header>
      <p className="dc-sr" role="status">{status}</p>
      {error && <Alert tone="danger">{error}</Alert>}
      <ol>
        {[...questions.filter((item) => !item.answer), ...questions.filter((item) => item.answer)].map((item) => {
          const expanded = open === item.id;
          return <li key={item.id} data-open={expanded || undefined} data-answered={item.answer ? true : undefined}>
            <div className="dc-question-head">
              <span className="dc-meta">{item.project}</span>
              <h2><button type="button" ref={expanded ? heading : undefined} aria-expanded={expanded}
                onClick={() => setOpen(expanded ? undefined : item.id)}>{item.question}</button></h2>
              {item.answer && !expanded && <p>
                <strong>{item.answer.choice}</strong>{item.answer.note && ` · ${item.answer.note}`}{" "}
                <button type="button" className="dc-link" disabled={busy} onClick={() => void save(item)}>Undo</button>
              </p>}
            </div>
            {expanded && <Card item={item} note={notes[item.id] ?? item.answer?.note ?? ""} busy={busy}
              onNote={(note) => setNotes((current) => ({ ...current, [item.id]: note }))}
              onAnswer={(choice, note) => void save(item, choice, note)} />}
          </li>;
        })}
      </ol>
      {left < questions.length && <p className="dc-meta dc-questions-apply">
        To use your answers, tell any agent to run <code>devcenter question apply</code>. It notes them all and
        sends your picks to conversations that are still open. If the agent runs on another machine, run{" "}
        <code>devcenter sync</code> here first.
      </p>}
    </section>
  );
}
