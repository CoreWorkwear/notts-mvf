import PreferredPosition from './PreferredPosition'
import { useEffect, useRef, useState } from 'react'
import Sheet from './Sheet'
import Toast from './Toast'
import ImageUpload from './ImageUpload'
import { supabase } from '../lib/supabase'
import { saveProfilePhoto } from '../lib/storage'
import { teamLabel } from '../lib/teams'
import { MIN_PASSWORD, POSITIONS } from '../lib/constants'
import { validatePlayer, diffMemberships, isSelf } from '../lib/players'

// Admin add/edit of a squad member. Add creates the login via a throwaway
// signUp client (trigger builds the profile, forced player/not-eligible);
// edit updates any field + role/eligibility/teams/active. A player can't demote
// or deactivate themselves (DB-enforced; locked here too). Password is reset
// (a link emailed to the player), never viewed.
// The squads list can't be trusted when it's empty — Players hands us [] if the
// teams fetch failed. Saving an EDIT then would diff against nothing (see
// diffMemberships), so the form refuses and says so instead of a clean save.
const SQUADS_NOT_LOADED = "Squads didn't load."

export default function PlayerForm({ open, onClose, onSaved, player, teams = [], currentUserId }) {
  const adding = !player
  const self = isSelf(player, currentUserId)
  const squadsMissing = teams.length === 0

  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [dob, setDob] = useState('')
  const [ecName, setEcName] = useState('')
  const [ecPhone, setEcPhone] = useState('')
  const [positions, setPositions] = useState([])
  const [preferred, setPreferred] = useState('')
  const [teamKeys, setTeamKeys] = useState([])
  const [role, setRole] = useState('player')
  const [active, setActive] = useState(true)
  const [isPlayer, setIsPlayer] = useState(true)
  const [approved, setApproved] = useState(true)
  const [password, setPassword] = useState('')

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [invalid, setInvalid] = useState(new Set())
  const clearInvalid = (k) => setInvalid((s) => { if (!s.has(k)) return s; const n = new Set(s); n.delete(k); return n })
  const formRef = useRef(null)
  // The headshot this form last saved, so a second upload in the same sitting
  // clears the first rather than the one the sheet opened with.
  const photoRef = useRef(null)

  // On a failed save, jump to (and focus) the first flagged field.
  useEffect(() => {
    if (invalid.size === 0) return
    const el = formRef.current?.querySelector('[aria-invalid="true"]')
    if (el) { el.scrollIntoView?.({ behavior: 'smooth', block: 'center' }); el.focus?.({ preventScroll: true }) }
  }, [invalid])

  useEffect(() => {
    if (!open) return
    setError(null); setNotice(null); setPassword(''); setInvalid(new Set())
    photoRef.current = player?.photo_url ?? null
    setFirstName(player?.first_name ?? '')
    setLastName(player?.last_name ?? '')
    setEmail(player?.email ?? '')
    setPhone(player?.phone ?? '')
    setDob(player?.dob ?? '')
    setEcName(player?.ec_name ?? '')
    setEcPhone(player?.ec_phone ?? '')
    setPositions(player?.positions ?? [])
    setPreferred(player?.preferred ?? '')
    setTeamKeys(player?.teamKeys ?? [])
    setRole(player?.role ?? 'player')
    setActive(player?.active ?? true)
    setIsPlayer(player?.is_player !== false)
    setApproved(player?.approved ?? true) // manager-added players are signed off by default
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const toggle = (arr, set, v) => set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v])

  // Squads this player asked for at signup that they haven't been given. Labels,
  // not keys, so it reads as the club says them.
  const askedFor = (player?.requested_teams ?? [])
    .filter((k) => !teamKeys.includes(k))
    .map((k) => teamLabel(teams.find((t) => t.key === k)))
    .filter(Boolean)

  async function resetPassword() {
    if (!confirm(`Send ${firstName || 'this player'} a password-reset link to ${email}?`)) return
    setBusy(true); setError(null); setNotice(null)
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin })
    setBusy(false)
    if (error) setError(error.message)
    else setNotice('Reset link sent to the player.')
  }

  // Permanent delete (distinct from active/inactive). Removes the login + profile;
  // goal/MOTM history stays under their name. Service-role Edge Function does it.
  async function deletePlayer() {
    const who = `${firstName} ${lastName}`.trim() || 'this player'
    if (!confirm(`Permanently delete ${who}?\n\nTheir account and login will be permanently removed. Goals, assists and MOTM stay under their name.\n\nChoose Inactive to keep the account.`)) return
    setBusy(true); setError(null); setNotice(null)
    try {
      const { data, error } = await supabase.functions.invoke('admin-delete-player', { body: { id: player.id } })
      if (error) throw error
      if (data?.error) throw new Error(data.error)
      // Deleted, but something was left behind (their photo files): say so
      // rather than close on a clean-looking success.
      if (data?.warning) { onSaved(); throw new Error(data.warning) }
      onSaved(); onClose()
    } catch (err) {
      setError(err.message || 'Could not delete the player.')
    } finally {
      setBusy(false)
    }
  }

  async function onSubmit(e) {
    e.preventDefault()
    const v = validatePlayer({ first_name: firstName, last_name: lastName, email, phone }, { needPassword: adding, password })
    if (v) {
      const bad = new Set()
      if (!firstName.trim()) bad.add('first')
      if (!lastName.trim()) bad.add('last')
      if (!email.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) bad.add('email')
      if (!phone.trim()) bad.add('phone')
      if (adding && (!password || password.length < MIN_PASSWORD)) bad.add('password')
      setInvalid(bad)
      setError(v)
      return
    }
    // Fail closed: an edit touches team_memberships, and without the squads
    // list we can't tell a failed fetch from "unticked everything". Nothing is
    // written — not even the other fields — so the manager isn't told "saved"
    // when their squad change silently didn't happen.
    if (!adding && squadsMissing) { setError(SQUADS_NOT_LOADED); return }
    setError(null); setBusy(true)
    try {
      if (adding) {
        const meta = {
          first_name: firstName.trim(), last_name: lastName.trim(), phone: phone.trim(),
          dob: dob || null, positions, preferred: preferred || null, teams: teamKeys,
          is_player: isPlayer,
        }
        // Server-side create via the admin Edge Function (service role). No
        // fallback: the old throwaway-signUp path could silently mask a broken
        // function deploy — surface the function's real error instead. On a
        // non-2xx, invoke() returns a FunctionsHttpError whose context is the
        // Response; the function puts the reason in its JSON body as { error }.
        const { data, error } = await supabase.functions.invoke('admin-create-player', {
          body: { email: email.trim(), password, ...meta },
        })
        if (error) {
          let msg = 'Could not create the player. Check your connection and try again.'
          try {
            const body = await error.context?.json?.()
            if (body?.error) msg = body.error
          } catch { /* keep the fallback message */ }
          throw new Error(msg)
        }
        if (data?.error) throw new Error(data.error)
        // The login was created but the squads didn't stick. Refresh the list
        // so the new player is there, then say so — closing quietly would hide
        // a player who can't answer for the team they were added to.
        if (data?.warning) { onSaved(); throw new Error(data.warning) }
      } else {
        // Duplicate-email guard (excluding this player). PII lives in
        // profile_private (self-or-admin RLS) — only admins reach this form.
        const { data: dupe } = await supabase.from('profile_private').select('profile_id').eq('email', email.trim()).neq('profile_id', player.id)
        if (dupe && dupe.length) throw new Error('Another player already uses that email.')

        const { error: upErr } = await supabase.from('profiles').update({
          first_name: firstName.trim(), last_name: lastName.trim(),
          positions, preferred: preferred || null,
          role, active, is_player: isPlayer, approved,
        }).eq('id', player.id)
        if (upErr) throw upErr

        const { error: pvErr } = await supabase.from('profile_private').update({
          email: email.trim(), phone: phone.trim(), dob: dob || null,
          ec_name: ecName.trim() || null, ec_phone: ecPhone.trim() || null,
        }).eq('profile_id', player.id)
        if (pvErr) throw pvErr

        const { toAdd, toRemove } = diffMemberships(player.teamIds, teamKeys, teams)
        if (toRemove.length) {
          const { error } = await supabase.from('team_memberships').delete().eq('profile_id', player.id).in('team_id', toRemove)
          if (error) throw error
        }
        if (toAdd.length) {
          const { error } = await supabase.from('team_memberships').insert(toAdd.map((team_id) => ({ profile_id: player.id, team_id })))
          if (error) throw error
        }
      }
      onSaved(); onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet open={open} onClose={onClose}>
      <Toast message={error} tone="error" onDismiss={() => setError(null)} />
      <Toast message={notice} tone="success" onDismiss={() => setNotice(null)} />
      <p className="kicker"><span className="kicker-rule">{adding ? 'ADD PLAYER' : 'EDIT PLAYER'}</span></p>
      <h2 className="display mt-2" style={{ fontSize: 'var(--type-title)' }}>{adding ? 'New player' : `${firstName} ${lastName}`}</h2>

      <form className="col gap-3 mt-4" onSubmit={onSubmit} ref={formRef}>
        <div className="row gap-2">
          <div className="field grow"><label className="label">First name</label>
            <input className="input" value={firstName} aria-invalid={invalid.has('first') || undefined}
              onChange={(e) => { setFirstName(e.target.value); clearInvalid('first') }} /></div>
          <div className="field grow"><label className="label">Surname</label>
            <input className="input" value={lastName} aria-invalid={invalid.has('last') || undefined}
              onChange={(e) => { setLastName(e.target.value); clearInvalid('last') }} /></div>
        </div>
        <div className="field"><label className="label">Email {adding ? '(their login)' : ''}</label>
          <input className="input" type="email" value={email} aria-invalid={invalid.has('email') || undefined}
            onChange={(e) => { setEmail(e.target.value); clearInvalid('email') }} /></div>
        <div className="field"><label className="label">Phone</label>
          <input className="input" value={phone} aria-invalid={invalid.has('phone') || undefined}
            onChange={(e) => { setPhone(e.target.value); clearInvalid('phone') }} /></div>

        {adding && (
          <div className="field"><label className="label">Starter password</label>
            <input className="input" value={password} aria-invalid={invalid.has('password') || undefined}
              onChange={(e) => { setPassword(e.target.value); clearInvalid('password') }} placeholder={`min ${MIN_PASSWORD} characters`} /></div>
        )}

        <div className="row gap-2">
          <div className="field grow"><label className="label">Date of birth</label>
            <input className="input" type="date" value={dob ?? ''} onChange={(e) => setDob(e.target.value)} /></div>
        </div>
        <PreferredPosition value={preferred} onChange={setPreferred} />

        {!adding && (
          <div className="row gap-2">
            <div className="field grow"><label className="label">Emergency contact</label>
              <input className="input" value={ecName} onChange={(e) => setEcName(e.target.value)} /></div>
            <div className="field grow"><label className="label">Emergency phone</label>
              <input className="input" value={ecPhone} onChange={(e) => setEcPhone(e.target.value)} /></div>
          </div>
        )}

        {!adding && (
          <div className="field">
            <label className="label">Headshot</label>
            {/* Into the player's OWN folder, like a self-upload: that is what
                lets the file be found and removed when they change it or are
                deleted. A flat players/<file> has no owner in its name. */}
            <ImageUpload
              folder={`players/${player.id}`} shape="round" maxDim={512}
              current={player?.photo_url}
              label={player?.photo_url ? 'Replace headshot' : 'Add headshot'}
              onUploaded={async (url) => {
                const { error } = await saveProfilePhoto(player.id, url, photoRef.current)
                if (error) setError(error.message)
                else photoRef.current = url
              }}
            />
          </div>
        )}

        <div className="field"><label className="label">Positions</label>
          <div className="row gap-2" style={{ flexWrap: 'wrap' }}>
            {POSITIONS.map((p) => (
              <button type="button" key={p} className="chip" aria-pressed={positions.includes(p)} onClick={() => toggle(positions, setPositions, p)}>{p}</button>
            ))}
          </div></div>

        <div className="field"><label className="label">Account type</label>
          <div className="row gap-2">
            <button type="button" className="chip" aria-pressed={isPlayer} onClick={() => setIsPlayer(true)}>Squad player</button>
            <button type="button" className="chip" aria-pressed={!isPlayer} onClick={() => setIsPlayer(false)}>Supporter</button>
          </div>
        </div>

        {isPlayer && (
          <div className="field"><label className="label">Team(s)</label>
            <div className="row gap-2">
              {teams.map((t) => (
                <button type="button" key={t.id} className={'chip' + (t.key === 'community' ? ' community' : '')}
                  aria-pressed={teamKeys.includes(t.key)} onClick={() => toggle(teamKeys, setTeamKeys, t.key)}>{teamLabel(t)}</button>
              ))}
            </div>
            {squadsMissing && (
              <p role="alert" style={{ fontSize: 'var(--type-sm)', color: 'var(--amber)', margin: 0 }}>
                {SQUADS_NOT_LOADED}{!adding && ' Squad editing unavailable.'}
              </p>
            )}
            {/* Signup no longer grants squads (0034) — everyone lands in the
                reserves and the manager moves them up. Show what they asked
                for so the request isn't lost between the two. */}
            {askedFor.length > 0 && (
              <span className="dim" style={{ fontSize: 'var(--type-caption)' }}>
                Requested squad · {askedFor.join(' and ')}
              </span>
            )}
          </div>
        )}

        {!adding && (
          <>
            <div className="field"><label className="label">Role</label>
              <div className="row gap-2" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <select className="select" style={{ width: 'auto' }} value={role} disabled={self} onChange={(e) => setRole(e.target.value)}>
                  <option value="player">Player</option>
                  <option value="admin">Admin</option>
                </select>
                <button type="button" className="chip" aria-pressed={active} disabled={self} onClick={() => setActive((a) => !a)}
                  style={{ color: active ? 'var(--green-bright)' : 'var(--red-bright)' }}>
                  {active ? 'Active' : 'Inactive'}
                </button>
                {/* Supporters are signed off too: it is what turns on their news
                    pushes and photo upload (both check `approved`). */}
                <button type="button" className="chip" aria-pressed={approved} onClick={() => setApproved((a) => !a)}
                  style={{ color: approved ? 'var(--green-bright)' : 'var(--amber)' }}>
                  {approved ? 'Signed off ✓' : 'Pending sign-off'}
                </button>
              </div>
              {self && <p className="dim" style={{ fontSize: 'var(--type-caption)', marginTop: 'var(--space-1)' }}>You can't change your own role or deactivate yourself.</p>}
            </div>

            <button type="button" className="btn btn-ghost btn-block" disabled={busy} onClick={resetPassword}>Reset password</button>
            {!self && (
              <button type="button" className="btn btn-ghost btn-block" disabled={busy} onClick={deletePlayer}
                style={{ color: 'var(--red-bright)', borderColor: 'var(--red)' }}>
                Delete permanently
              </button>
            )}
          </>
        )}

        <div className="sheet-actions">
          <button className="btn btn-primary btn-block" disabled={busy}>
            {busy ? 'Saving…' : adding ? 'Create player' : 'Save changes'}
          </button>
        </div>
      </form>
    </Sheet>
  )
}
