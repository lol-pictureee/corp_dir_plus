import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { api, write } from './api';
import type { Detail, Protocol, Status } from './meetings';
import { ProtocolView, statusLabels, timestamp } from './meetings';
import { Dialog, ErrorBox, Skeleton } from './ui';

type Recording = { id: number; status: Status; created_at: string; published_at: string | null };
const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });

function fineTimestamp(seconds: number) {
  const centiseconds = Math.round(seconds * 100);
  return timestamp(Math.floor(centiseconds / 100)) + ',' + String(centiseconds % 100).padStart(2, '0');
}

function revealWithin(scroll: HTMLElement, target: Element) {
  const bounds = scroll.getBoundingClientRect();
  const active = target.getBoundingClientRect();
  if (active.top < bounds.top || active.bottom > bounds.bottom) {
    scroll.scrollTop += active.top - bounds.top - 8;
  }
}

type TextMatch = { start: number; end: number; index: number };

function markedText(text: string, matches: TextMatch[] | undefined, selected: number, time: number,
  onSelect: ((index: number) => void) | undefined) {
  if (!matches?.length) return text;
  return <>
    {matches.map(({ start, end, index }, i) => <Fragment key={start}>
      {text.slice(matches[i - 1]?.end ?? 0, start)}
      <mark data-current-match={index === selected ? true : undefined}>
        {onSelect ? <button type="button" className="call-match-seek"
          aria-label={'Перейти к совпадению «' + text.slice(start, end) + '»: ' + fineTimestamp(time)}
          onClick={() => onSelect(index)}>{text.slice(start, end)}</button> : text.slice(start, end)}
      </mark>
    </Fragment>)}
    {text.slice(matches[matches.length - 1].end)}
  </>;
}

export function CallRecordings({ path, organizer }: { path: string; organizer: boolean }) {
  const [selected, setSelected] = useState<number | null>();
  const url = path + '/recordings';
  const query = useQuery({ queryKey: ['call-recordings', path], queryFn: ({ signal }) => api<Recording[]>(url, { signal }),
    refetchInterval: organizer ? 4000 : 12000 });
  const current = selected === undefined
    ? (organizer ? query.data?.[0] : undefined)
    : query.data?.find(row => row.id === selected);
  return <section className="surface call-notice" aria-label="Записи и протоколы">
    <h2>Записи и протоколы</h2>
    <ErrorBox error={query.error} retry={() => void query.refetch()} />
    {query.isPending && <Skeleton />}
    {query.data?.length === 0 && <p className="muted">{organizer
      ? 'После остановки записи в Jitsi здесь появится аудио. Расшифровка и протокол запустятся автоматически.'
      : 'Организатор ещё не опубликовал протокол.'}</p>}
    {query.data?.map(row => <div className="call-row" key={row.id}>
      <button className="button" aria-expanded={row.id === current?.id} onClick={() => setSelected(row.id === current?.id ? null : row.id)}>
        Запись №{row.id} · {date.format(new Date(row.created_at))}
      </button>
      <span className="muted">{row.published_at ? 'Протокол опубликован' : statusLabels[row.status]}</span>
    </div>)}
    {current && <RecordingDetail key={current.id} row={current} path={url} organizer={organizer}
      close={() => setSelected(null)} />}
  </section>;
}

function RecordingDetail({ row, path, organizer, close }: {
  row: Recording; path: string; organizer: boolean; close: () => void;
}) {
  const [confirmation, setConfirmation] = useState<'publish' | 'item'>();
  const [audioFailed, setAudioFailed] = useState(false);
  const [playhead, setPlayhead] = useState<number | null>(null);
  const [followPlayback, setFollowPlayback] = useState(true);
  const [search, setSearch] = useState('');
  const [matchIndex, setMatchIndex] = useState(0);
  const audio = useRef<HTMLAudioElement>(null);
  const transcriptScroll = useRef<HTMLDivElement>(null);
  const pendingSeek = useRef<number | null>(null);
  const query = useQueryClient();
  const url = path + '/' + row.id;
  const audioUrl = '/api' + url + '/audio';
  function applySeek() {
    const player = audio.current;
    const target = pendingSeek.current;
    if (!player || target === null || player.readyState < 1) return;
    player.currentTime = Number.isFinite(player.duration) ? Math.min(target, player.duration) : target;
    pendingSeek.current = null;
  }
  function seekTo(seconds: number) {
    if (!Number.isFinite(seconds)) return;
    pendingSeek.current = Math.max(0, seconds);
    applySeek();
  }
  const detail = useQuery({ queryKey: ['call-recording-detail', url],
    queryFn: ({ signal }) => api<Detail>(url + '/detail', { signal }),
    enabled: organizer, refetchInterval: 4000 });
  const published = useQuery({ queryKey: ['call-recording-protocol', url],
    queryFn: ({ signal }) => api<Protocol>(url + '/protocol', { signal }), enabled: !organizer });
  const action = useMutation({
    mutationFn: (command: 'publish' | 'retry' | 'item') =>
      write(url + '/' + command, command === 'item' ? 'DELETE' : 'POST'),
    onSuccess: async (_data, command) => {
      setConfirmation(undefined);
      if (command === 'item') close();
      await query.invalidateQueries({ queryKey: ['call-recordings'] });
      if (command !== 'item') await detail.refetch();
    },
  });
  const protocol = organizer ? detail.data?.summary : published.data;
  const segments = detail.data?.segments;
  const timeline = useMemo(() => [
    ...(segments ?? []).map(segment => ({ ...segment, kind: 'speech' as const })),
    ...(detail.data?.speech_overlaps ?? []).map(span => ({ ...span, kind: 'overlap' as const })),
  ].sort((a, b) => a.start_time - b.start_time), [segments, detail.data?.speech_overlaps]);
  const needle = search.trim();
  const matches = useMemo(() => {
    const byRow = new Map<number, TextMatch[]>();
    let count = 0;
    if (needle) {
      const literal = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
      timeline.forEach((seg, rowIndex) => {
        if (seg.kind !== 'speech') return;
        const row = Array.from(seg.text.matchAll(literal), match =>
          ({ start: match.index, end: match.index + match[0].length, index: count++ }));
        if (row.length) byRow.set(rowIndex, row);
      });
    }
    return { byRow, count };
  }, [needle, timeline]);
  const selectedMatch = Math.min(matchIndex, matches.count - 1);
  function moveMatch(step: number) {
    if (matches.count > 0) setMatchIndex((selectedMatch + step + matches.count) % matches.count);
  }

  // When speech intervals overlap, follow the most recently started utterance.
  let activeIndex = -1;
  if (playhead !== null && !audioFailed) {
    for (let i = timeline.length - 1; i >= 0; i--) {
      const seg = timeline[i];
      if (seg.kind === 'speech' && seg.start_time <= playhead && playhead < seg.end_time) {
        activeIndex = i;
        break;
      }
    }
  }
  useEffect(() => {
    if (!followPlayback || needle) return;
    const scroll = transcriptScroll.current;
    const row = scroll?.querySelector('[aria-current="true"]');
    if (!scroll || !row) return;
    revealWithin(scroll, row);
  }, [activeIndex, followPlayback, needle, timeline]);
  useEffect(() => {
    const scroll = transcriptScroll.current;
    const result = scroll?.querySelector('[data-current-match]');
    if (scroll && result) revealWithin(scroll, result);
  }, [selectedMatch, matches]);
  const busy = row.status === 'transcribing' || row.status === 'analyzing';
  return <div className="call-notice">
    <ErrorBox error={detail.error ?? published.error ?? action.error} />
    {organizer && <div className="call-actions">
      <a className="button" href={audioUrl} download>Скачать аудио</a>
      {row.status === 'completed' && <>
        <a className="button" href={'/api' + url + '/export?format=markdown'} download>Markdown</a>
        <a className="button" href={'/api' + url + '/export?format=json'} download>JSON</a>
      </>}
      {row.status === 'completed' && !row.published_at &&
        <button className="button primary" onClick={() => setConfirmation('publish')}>Опубликовать протокол</button>}
      {row.status === 'error' && !row.published_at &&
        <button className="button" disabled={action.isPending} onClick={() => action.mutate('retry')}>Повторить обработку</button>}
      <button className="button" disabled={busy} onClick={() => setConfirmation('item')}>Удалить запись</button>
    </div>}
    {organizer && <div className="call-player">
      <audio ref={audio} controls preload="metadata" src={audioUrl} aria-label="Аудиозапись созвона"
        onLoadedMetadata={applySeek}
        onTimeUpdate={event => setPlayhead(event.currentTarget.ended ? null : event.currentTarget.currentTime)}
        onSeeked={event => setPlayhead(event.currentTarget.ended ? null : event.currentTarget.currentTime)}
        onEnded={() => setPlayhead(null)} onError={() => setAudioFailed(true)} />
      {audioFailed && <p role="status" className="muted">Не удалось открыть аудио в плеере. Попробуйте скачать запись.</p>}
    </div>}
    {(organizer ? detail.isPending : published.isPending) && <Skeleton />}
    {organizer && timeline.length > 0 && <section className="meeting-transcript call-transcript" aria-label="Расшифровка по спикерам">
      <header className="call-transcript-header">
        <h3>Расшифровка: кто что сказал</h3>
        <label className="check call-follow-playback">
          <input type="checkbox" role="switch" checked={followPlayback} onChange={event => setFollowPlayback(event.target.checked)} />
          Автопрокрутка
        </label>
      </header>
      {!segments?.some(seg => seg.speaker) && <p className="muted">Говорящие не размечены.</p>}
      {Boolean(segments?.length) && <div className="call-transcript-search" role="search" aria-label="Поиск по расшифровке">
        <input type="search" aria-label="Поиск по расшифровке" placeholder="Найти слово или фразу" value={search}
          onChange={event => { setSearch(event.target.value); setMatchIndex(0); }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            moveMatch(event.shiftKey ? -1 : 1);
          }} />
        <div className="call-search-actions">
          <button type="button" className="button" disabled={matches.count < 2} onClick={() => moveMatch(-1)}>Назад</button>
          <button type="button" className="button" disabled={matches.count < 2} onClick={() => moveMatch(1)}>Дальше</button>
          <span className="muted" role="status">{needle && (matches.count ? `Совпадение ${selectedMatch + 1} из ${matches.count}` : 'Совпадений нет')}</span>
        </div>
        {needle && followPlayback && <small className="muted">На время поиска автопрокрутка приостановлена.</small>}
      </div>}
      <div ref={transcriptScroll} className="call-transcript-scroll" role="region" aria-label="Реплики по времени" tabIndex={0}>
        <ol>{timeline.map((seg, index) => seg.kind === 'overlap'
          ? <li className="call-overlap" key={'overlap-' + index}>
            <div className="call-overlap-content">
              <button type="button" className="call-timecode call-overlap-range" disabled={audioFailed}
                aria-label={'Перейти к одновременной речи: ' + fineTimestamp(seg.start_time) + '–' + fineTimestamp(seg.end_time)}
                onClick={() => seekTo(seg.start_time)}>{fineTimestamp(seg.start_time)}–{fineTimestamp(seg.end_time)}</button>
              <strong>Говорят одновременно</strong>
              <p>Расшифровка этого участка может быть неполной.</p>
            </div>
          </li>
          : <li key={'speech-' + index} aria-current={index === activeIndex ? true : undefined}>
          <button type="button" className="call-timecode" disabled={audioFailed}
            aria-label={'Перейти к реплике: ' + fineTimestamp(seg.start_time)}
            onClick={() => seekTo(seg.start_time)}><time>{timestamp(seg.start_time)}</time></button>
          <div>
            <strong className={seg.speaker ? undefined : 'muted'}>{seg.speaker ?? 'Спикер не определён'}:</strong>
            <p>{markedText(seg.text, matches.byRow.get(index), selectedMatch, seg.start_time, audioFailed ? undefined : match => {
              setMatchIndex(match);
              seekTo(seg.start_time);
            })}</p>
          </div>
        </li>)}</ol>
      </div>
    </section>}
    {protocol && <ProtocolView protocol={protocol} />}
    {confirmation && <Dialog title={confirmation === 'publish' ? 'Опубликовать протокол?' : 'Удалить запись?'}
      close={() => setConfirmation(undefined)}>
      <p>{confirmation === 'publish'
        ? 'Приглашённые смогут прочитать протокол. Аудио и расшифровка останутся доступны только организатору.'
        : 'Аудио, расшифровка и протокол будут удалены из приложения. Это действие нельзя отменить.'}</p>
      <ErrorBox error={action.error} />
      <div className="call-actions">
        <button className="button primary" disabled={action.isPending} onClick={() => action.mutate(confirmation)}>
          {confirmation === 'publish' ? 'Опубликовать' : 'Удалить'}
        </button>
        <button className="button" onClick={() => setConfirmation(undefined)}>Отмена</button>
      </div>
    </Dialog>}
  </div>;
}
