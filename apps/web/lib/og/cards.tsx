import type { CSSProperties, ReactNode } from 'react';
import { SITE_DESCRIPTION, SITE_NAME } from '../site';

// The layouts of the generated images (1200 x 630), as plain data in and elements out. They use the
// light palette of the design tokens (UI 1) whatever the viewer's theme, because an image is shown
// out of context, and only what Satori supports: flexbox, no grid, every element with several
// children is a flex container. Nothing here draws a score, a rank or generated text (ADR 0005).

export const OG_SIZE = { width: 1200, height: 630 } as const;

const COLOR = {
  bg: '#fafafa',
  surface: '#ffffff',
  fg: '#18181b',
  muted: '#52525b',
  subtle: '#71717a',
  border: '#e4e4e7',
  accent: '#256abf',
} as const;

const SANS = 'Inter, Inter Ext';
const MONO = 'JetBrains Mono, Inter, Inter Ext';

const frame: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  width: '100%',
  height: '100%',
  padding: '48px 72px',
  background: COLOR.bg,
  color: COLOR.fg,
  fontFamily: SANS,
};

/** One line, cut with an ellipsis at the box edge when it is still too long. */
const oneLine: CSSProperties = {
  display: 'block',
  overflow: 'hidden',
  whiteSpace: 'nowrap',
  textOverflow: 'ellipsis',
};

function Wordmark() {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
      <div
        style={{
          display: 'flex',
          width: 14,
          height: 36,
          background: COLOR.accent,
          borderRadius: 4,
        }}
      />
      <div style={{ display: 'flex', fontSize: 34, fontWeight: 600, letterSpacing: -0.5 }}>
        {SITE_NAME}
      </div>
    </div>
  );
}

function TopBar({ right }: { right?: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
      <Wordmark />
      {right ? (
        <div style={{ display: 'flex', fontSize: 26, color: COLOR.muted }}>{right}</div>
      ) : null}
    </div>
  );
}

export interface OgFact {
  label: string;
  value: string;
  /** A short qualifier under the label ("as of HEAD"). */
  note?: string;
}

function Facts({ facts }: { facts: readonly OgFact[] }) {
  return (
    <div
      style={{
        display: 'flex',
        width: '100%',
        borderTop: `2px solid ${COLOR.border}`,
        paddingTop: 24,
      }}
    >
      {facts.map((fact, index) => (
        <div
          key={fact.label}
          style={{
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
            paddingLeft: index === 0 ? 0 : 24,
            borderLeft: index === 0 ? 'none' : `2px solid ${COLOR.border}`,
          }}
        >
          <div style={{ display: 'flex', fontSize: 60, fontWeight: 600, letterSpacing: -1.5 }}>
            {fact.value}
          </div>
          <div style={{ display: 'flex', fontSize: 26, color: COLOR.muted, marginTop: 2 }}>
            {fact.label}
          </div>
          <div style={{ display: 'flex', fontSize: 26, color: COLOR.subtle }}>
            {fact.note ?? ''}
          </div>
        </div>
      ))}
    </div>
  );
}

function Initial({ name }: { name: string }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 112,
        height: 112,
        borderRadius: 56,
        background: COLOR.surface,
        border: `2px solid ${COLOR.border}`,
        color: COLOR.muted,
        fontSize: 52,
        fontWeight: 600,
        flexShrink: 0,
      }}
    >
      {name.trim().charAt(0).toUpperCase() || '?'}
    </div>
  );
}

function Footer({ children }: { children: string }) {
  return (
    <div
      style={{ display: 'flex', width: '100%', marginTop: 22, fontSize: 22, color: COLOR.subtle }}
    >
      {children}
    </div>
  );
}

function Row({ children, gap = 0 }: { children: ReactNode; gap?: number }) {
  return <div style={{ display: 'flex', alignItems: 'center', gap }}>{children}</div>;
}

export interface PersonOgProps {
  name: string;
  /** Null for a user whose login another account took over: no "@" line. */
  login: string | null;
  /** `owner/name`. */
  repo: string;
  period: string;
  areas: readonly string[];
  facts: readonly OgFact[];
  asOf: string;
}

/** The proof card and the person page (UI 4.9): who, where, when, four labeled facts, top areas. */
export function PersonImage(props: PersonOgProps) {
  return (
    <div style={frame}>
      <TopBar right={props.period} />
      <div style={{ display: 'flex', flex: 1, flexDirection: 'column', justifyContent: 'center' }}>
        <Row gap={36}>
          <Initial name={props.name} />
          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
            <div style={{ ...oneLine, fontSize: 68, fontWeight: 600, letterSpacing: -1.5 }}>
              {props.name}
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                gap: 12,
                fontSize: 32,
                color: COLOR.muted,
                marginTop: 4,
                minWidth: 0,
              }}
            >
              {props.login ? (
                <div style={{ display: 'flex', flexShrink: 0 }}>{`@${props.login}`}</div>
              ) : null}
              <div style={{ display: 'flex', color: COLOR.subtle }}>
                {props.login ? 'in' : 'Contributor in'}
              </div>
              <div
                style={{
                  ...oneLine,
                  fontFamily: MONO,
                  color: COLOR.accent,
                  fontSize: 30,
                  minWidth: 0,
                }}
              >
                {props.repo}
              </div>
            </div>
          </div>
        </Row>
        {props.areas.length > 0 ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 16,
              marginTop: 32,
              fontSize: 26,
              color: COLOR.muted,
            }}
          >
            <div style={{ display: 'flex' }}>Mostly in</div>
            {props.areas.map((area) => (
              <div
                key={area}
                style={{
                  display: 'flex',
                  fontFamily: MONO,
                  fontSize: 24,
                  color: COLOR.fg,
                  background: COLOR.surface,
                  border: `2px solid ${COLOR.border}`,
                  borderRadius: 8,
                  padding: '4px 14px',
                }}
              >
                {area}
              </div>
            ))}
          </div>
        ) : null}
      </div>
      <Facts facts={props.facts} />
      <Footer>{`Data as of ${props.asOf}`}</Footer>
    </div>
  );
}

export interface RepoOgProps {
  /** `owner/name`. */
  repo: string;
  description: string;
  facts: readonly OgFact[];
  asOf: string;
}

/** The repository dashboard. */
export function RepoImage(props: RepoOgProps) {
  return (
    <div style={frame}>
      <TopBar right="Repository" />
      <div style={{ display: 'flex', flex: 1, flexDirection: 'column', justifyContent: 'center' }}>
        <div
          style={{
            ...oneLine,
            fontFamily: MONO,
            fontSize: 60,
            fontWeight: 600,
            letterSpacing: -1.5,
          }}
        >
          {props.repo}
        </div>
        {props.description ? (
          <div style={{ display: 'flex', fontSize: 30, color: COLOR.muted, marginTop: 18 }}>
            {props.description}
          </div>
        ) : null}
      </div>
      <Facts facts={props.facts} />
      <Footer>{`Data as of ${props.asOf}`}</Footer>
    </div>
  );
}

export interface ProfileOgProps {
  name: string;
  login: string | null;
  /** Up to four repository names, `owner/name`. */
  repos: readonly string[];
  moreRepos: number;
  facts: readonly OgFact[];
  period: string;
  /** "Sum across N repositories". */
  totalsLabel: string;
}

/** The cross-repository profile: totals of additive counts only, under their label. */
export function ProfileImage(props: ProfileOgProps) {
  return (
    <div style={frame}>
      <TopBar right={props.period} />
      <div style={{ display: 'flex', flex: 1, flexDirection: 'column', justifyContent: 'center' }}>
        <Row gap={36}>
          <Initial name={props.name} />
          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
            <div style={{ ...oneLine, fontSize: 68, fontWeight: 600, letterSpacing: -1.5 }}>
              {props.name}
            </div>
            {props.login ? (
              <div style={{ ...oneLine, fontSize: 32, color: COLOR.muted, marginTop: 4 }}>
                {`@${props.login}`}
              </div>
            ) : null}
          </div>
        </Row>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 12,
            marginTop: 30,
            fontSize: 24,
          }}
        >
          {props.repos.map((repo) => (
            <div
              key={repo}
              style={{
                display: 'flex',
                fontFamily: MONO,
                background: COLOR.surface,
                border: `2px solid ${COLOR.border}`,
                borderRadius: 8,
                padding: '4px 14px',
              }}
            >
              {repo}
            </div>
          ))}
          {props.moreRepos > 0 ? (
            <div style={{ display: 'flex', color: COLOR.muted }}>{`+${props.moreRepos} more`}</div>
          ) : null}
        </div>
      </div>
      <div
        style={{
          display: 'flex',
          fontSize: 26,
          fontWeight: 600,
          color: COLOR.muted,
          marginBottom: 14,
        }}
      >
        {props.totalsLabel}
      </div>
      <Facts facts={props.facts} />
    </div>
  );
}

/**
 * The image for everything that has no data of its own or must not show any: the site, an unknown
 * address, a private repository. It names the product and nothing else.
 */
export function GenericImage() {
  return (
    <div style={{ ...frame, justifyContent: 'center' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 28 }}>
        <div
          style={{
            display: 'flex',
            width: 28,
            height: 112,
            background: COLOR.accent,
            borderRadius: 8,
          }}
        />
        <div style={{ display: 'flex', fontSize: 112, fontWeight: 600, letterSpacing: -3 }}>
          {SITE_NAME}
        </div>
      </div>
      <div style={{ display: 'flex', fontSize: 52, color: COLOR.fg, marginTop: 36 }}>
        See who shipped what.
      </div>
      <div
        style={{ display: 'flex', fontSize: 30, color: COLOR.muted, marginTop: 18, maxWidth: 900 }}
      >
        {SITE_DESCRIPTION}
      </div>
    </div>
  );
}
