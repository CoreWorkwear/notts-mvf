// What the club does with a member's details, said where they hand them over
// (the Join form) and again where they edit them (You, Edit details).
//
// Every line here describes what the app actually does, and each one is pinned
// to the rule that makes it true. If one of those rules changes, change the
// sentence with it:
//   who sees what      profiles_select / profile_private_select (0033, 0039)
//   signed off first   current_club_id() (0039)
//   change your own    profiles_update / profile_private_update (0062)
//   subs               the ledger (0045 on); card details stay with Stripe Checkout
//   leaving            anonymise_and_delete_profile + admin-delete-player; the
//                      ledger keeps player_name, match records keep the name
//
// It is a plain-English summary, not the club's full privacy policy: how long
// records are kept and who to write to are the club's to decide and add.
export default function PrivacyNotice({ lead = true }) {
  return (
    <div className="privacy-notice">
      {lead && (
        <p className="privacy-lead">
          The club uses your details to run fixtures, availability, line-ups and subs.
          Your email and phone number are only shown to you and the club's managers.
        </p>
      )}
      <details>
        <summary>How your details are used</summary>
        <dl>
          <dt>What the club keeps</dt>
          <dd>Your name, email and phone number, and for players the squad and positions you play. You can add a photo, date of birth and an emergency contact later. None of those is required.</dd>
          <dt>Who sees it</dt>
          <dd>Managers see your details so they can sign you off. Other members see nothing of yours until then. After that, signed-off members can see your name, photo, positions, availability and line-ups. Your email, phone number, date of birth and emergency contact are only ever shown to you and the club's managers.</dd>
          <dt>Subs</dt>
          <dd>Managers keep a record of what you owe and what you have paid. Card payments are taken by Stripe, and the club never sees your card number.</dd>
          <dt>Where it is held</dt>
          <dd>The app's data is held for the club by Supabase and the app is delivered by Cloudflare. Reminders reach your phone through your browser's notification service, and only if you turn them on.</dd>
          <dt>Leaving</dt>
          <dd>Ask a manager to delete your account. Your login, contact details and photo are removed. Goals, assists, line-ups and Man of the Match awards stay in the match records under your name, and so does the club's record of subs you paid.</dd>
          <dt>Your details, your say</dt>
          <dd>Once a manager has signed you off, you can see your details and change most of them under You, for as long as your account is active. For a copy of what the club holds, or anything else about your details, speak to a manager.</dd>
        </dl>
      </details>
    </div>
  )
}
