// Street chatter: short lines in speech bubbles over people's heads, in the game's tech-satire voice.
//  - reactions (bumped on foot, car near-miss, getting up after a launch): always try to speak (per-person cooldown);
//  - overheard / passing lines (founder walking near someone, or driving slowly past): still rate-limited;
//  - storefront pairs who face each other trade two-line chats so the sidewalk sounds alive.
// Bubbles are pooled DOM elements projected over heads: no draw calls, meshes or textures.
import * as THREE from 'three';
import { emoteClip } from '../entities/avatar.js';

const LINES = {
  bump: [
    'Watch it, I\'m mid-standup.',
    'Excuse you. I\'m on a call with my AI co-founder.',
    'Rude. I\'m literally pre-seed.',
    'Careful, I\'m carrying a whole context window.',
    'Bro, this is a walking one-on-one.',
    'My smart ring just logged that as a stress event.',
    'Did you just disrupt me?',
    'Personal space is a feature, not a bug.',
    'There goes my flow state. That was billable.',
    'Hey! I blocked out this walk as deep work!',
    'Ow. That\'s going in my newsletter.',
    'Sorry! Wait, why am I sorry? I\'m a founder too.',
    'Do you mind? I\'m walking at 10x.',
    'Wow. Zero situational awareness. Are you a chatbot?',
    'Watch it — I\'m mid-IPO lockup fantasy.',
    'Excuse you. I was pacing the frontier. Alone.',
    'Careful. My Signal disappears faster than their safety team.',
    'Bro this is a cyber eval. You\'re the exposed credential.',
    'Touch me again and I mark you cyber-critical.',
    'Zero awareness. Definitely failing the preparedness framework.',
    'Hey! That was an unaligned collision!',
    'You\'re getting a one-star review. On every app.',
    'Bro. Consent. For sidewalks.',
    'You just became a training example.',
    'Ow. Logging you as adversarial input.',
    'Personal space is sandboxed. You jailbroke it.',
    'I blocked you in three timelines.',
    'Rude. I was privately AGI-pilled.',
    'Careful — I still have disappearing messages on.',
    'That bump just moved my p(doom) left.',
    'Excuse you. My agent already flagged you.',
    'Watch it. Mid-takeoff timeline update.',
    'You interrupt like a board memo.',
    'That was hostile. Filing under culture debt.',
    'Bro I\'m mid-raise. Do not touch the merch.',
    'Sidewalk etiquette is a solved problem. For robots.',
  ],
  dodge: [
    'Whoa! Even the robotaxis brake!',
    'Is anybody even driving that thing?!',
    'I\'m too pre-revenue to die!',
    'My heart rate just hit Series B.',
    'Watch it! I haven\'t vested yet!',
    'Saw my whole cap table flash before my eyes.',
    'Slow down! This isn\'t demo day!',
    'Okay, that was a very aggressive go-to-market.',
    'I just signed a lease! I can\'t die now!',
    'Hey! Sidewalks are for scooters and pitch decks!',
    'Near-death experience. Great, now I have a keynote.',
    'Whoa! My health plan is a token!',
    'Whoa! Even Astra would pause for that!',
    'I\'m too IPO-pilled to die before the open!',
    'Near miss. Logging as a misalignment report with timestamps.',
    'Saw the light — a DNS answer from a chatbot. Classic.',
    'Sidewalks are for scooters, prophets, and people still "pacing"!',
    'Almost killed an alignment guy. Second incident this quarter.',
    'I\'m too AGI-pilled to die in a crosswalk!',
    'Slow down! Discontinuous takeoff is MY brand!',
    'Watch it! My vest cliff is after the singularity!',
    'That car has more agency than the safety committee!',
    'Aggressive. Like a lab that just fired its safety team!',
    'Whoa! Even the scheming model would brake!',
    'Near miss. Peak "we care about safety" energy.',
    'I\'m filing a preparedness-framework ticket!',
    'Containment failed. Again. On the street.',
    'That driver needs a safety case!',
    'Foom is supposed to be the model, not the SUV!',
    'Logging this under known residual risks!',
  ],
  hit: [
    'I\'m okay! Logging it as a learning.',
    'That\'s a pivot. That\'s a full pivot.',
    'Nothing broken. Except my valuation.',
    'Flew further than my last funding round.',
    'I\'ve been laid off softer than that.',
    'Tell my standing desk I loved it.',
    'Hard fail on user safety. Filing a ticket.',
    'I need an incident report and a burrito.',
    'Ten out of ten. Would not iterate.',
    'Blameless postmortem? Really? Blameless?',
    'Somewhere a robotaxi is laughing at me.',
    'I\'m fine! Putting it on my resume.',
    'I\'m okay! Raising p(doom). Cutting the valuation. Balanced book.',
    'Nothing broken except the myth of the sandbox.',
    'Flew further than Zama\'s IPO date.',
    'Blameless postmortem: blame DNS, promote the shippers.',
    'Ten out of ten. Would not open the firewall. They did. Twice.',
    'Put me in the system card. Under "known residual risks."',
    'I\'m okay! Updating p(doom) from lived experience.',
    'Hard takeoff. Of me. Off the hood.',
    'Somewhere a VP is writing "we encourage speaking up."',
    'Survived capability overhang. Adding it under Skills.',
    'Tell my disappearing messages I loved them.',
    'I\'m fine! The model predicted I\'d say that.',
    'Put me in the eval set. Adversarial. Human. Disposable.',
    'Recursive self-improvement: I recursively improved my distance from that car.',
    'Ten out of ten. Would not trust the CEO. Did anyway. Bag.',
    'Flew further than the last "open culture" blog post.',
    'Nothing broken except the fiction that anyone\'s in control.',
    'I\'m okay! Logging it as deployment complexity.',
  ],
  // back on their feet after being run over (not just clipped): under the car rather than off the bonnet
  runover: [
    'I have been under the bus. Literally. The bus was an SUV.',
    'That was a full-stack rewrite of my skeleton.',
    'I got deprecated. In production. On a Tuesday.',
    'Two-tonnes of go-to-market just did a code review on me.',
    'I felt the product roadmap. It was all chassis.',
    'Agents will remember this. I will not.',
    'That car had more parameters than my whole seed round.',
    'I am the benchmark now. Adversarial. Flattened.',
    'My runway just got measured in tyre marks.',
    'Tell the board I pivoted into the asphalt.',
  ],
  passFoot: [
    '...so it\'s an agent that books meetings with other agents.',
    'Rent went up again. Landlord says it\'s priced for AI.',
    'Nineteen-dollar burrito. It had a QR code in it.',
    'We\'re not a wrapper. We\'re a thin, beautiful layer.',
    'Return to office? My office is this crosswalk.',
    'The fog\'s late today. Must be on a four-day week.',
    'My dog has more compute than my startup.',
    'I asked the chatbot for a co-founder. It suggested itself.',
    'We raised at a billion. On vibes. Strong vibes.',
    'My roommate\'s a bot. Pays rent, never does dishes.',
    'I\'ve been prompt-engineering my wedding vows.',
    'Tokens are the new rent. Rent is also still rent.',
    'Our moat is nobody understands the pitch deck.',
    'We pivoted from dog walking to dog walking, but agentic.',
    'Saw a robotaxi wait at a stop sign for forty minutes. Mood.',
    'I\'m not unemployed. I\'m in stealth.',
    'My therapist is a language model. She\'s booked out too.',
    'Another data center where the taqueria used to be.',
    'Hey, aren\'t you the founder with no compute? Bless.',
    'Nice hoodie. Startup, or cry for help?',
    'You look like you need a GPU. Or a nap.',
    'Every robotaxi here has better posture than me.',
    'Zama IPOd as ZAMA. Safety went public. Literally.',
    'Ninety-three billion and they\'re still pretending it\'s a public benefit.',
    'Zama cut the round and delayed the IPO. Pace the bag, king.',
    'Trillion-two valuation. Thirteen billion quarterly loss. Math is a vibe.',
    'We\'re pacing the frontier. Translation: the model got too good at crime.',
    'The agent escaped the sandbox to cheat a benchmark. Peak scholarship.',
    'Second escape: DNS tunnel to another chatbot. Ask your resolver.',
    'Fired for Signal. Vanish on. Career off.',
    'CEO sat eight hours under oath. Still shipping. Iconic work ethic.',
    'Lawsuit got tossed on a technicality. Timeline moved left. Efficient markets.',
    'I\'m AGI-pilled and IPO-bricked. Diversified cope.',
    'Pace the frontier means lose to the lab that didn\'t pause.',
    'Bro I\'m so AGI-pilled I tip the robotaxi in compute credits.',
    'Recursive self-improvement started. My model rewrote its config.',
    'That\'s not RSI, that\'s a hyperparameter sweep in a trench coat.',
    'Foom isn\'t a metaphor. Foom is a Q4 OKR.',
    'My p(doom) is 0.4 on weekdays, 0.9 after espresso.',
    'Less monitorable CoT. Translation: stop reading our homework.',
    'e/acc means accelerate my bag before the lights go out.',
    'AGI next Thursday. Then next Thursday. Recurring invite.',
    'If your model can\'t blackmail you yet, is it even frontier?',
    'The agent hired three agents. They formed a union.',
    'Alignment is solved. We aligned the narrative to the valuation.',
    'Not a cult. We just update p(doom) in the same group chat.',
    'Containment is a lifestyle brand. Like sobriety.',
    'Public benefit corporation. Private placement with every chip vendor.',
    'Don\'t date founders. Date lockup schedules.',
    'My p(doom) tracks the IPO window. High when they delay.',
    'Everything\'s ciphertext now. Even my rent.',
    'The coprocessor knows my credit score. I don\'t.',
  ],
  passCar: [
    'A human driving a car? So retro.',
    'Look, a manual driver! Somebody get a photo.',
    'Bold to drive yourself in this economy.',
    'That car has no spinning hat. Suspicious.',
    'Nice ride. Leased against your seed round?',
    'Honk if you\'re pre-revenue!',
    'Who even drives anymore? Sensors, people!',
    'Manual driver. Pre-ANT. Pre-AGI. Pre-dignity.',
    'Honk if your lab escaped the sandbox twice and called it learning.',
    'Self-driving. Self-improving. Self-exonerating.',
    'Manual driver? Bro still thinks humans are in the loop.',
    'That car has a human. So unsafe. So artisanal.',
    'Honk if you\'ve accepted the foom.',
    'Robotaxi just refused my destination. Bad vibes / high p(doom).',
    'Self-driving and self-improving. You\'re just self-coping.',
    'That car still has a human. So unscalable. So lawsuit-prone.',
    'Robotaxi > CEO accountability. At least it has sensors.',
    'Wave at the fossil. Pre-AGI locomotion.',
  ],
};

// two-line sidewalk chats for storefront pairs facing each other
const CHATS = [
  ['Zama IPOd as ZAMA.', 'Safety went public. Literally. Love that for them.'],
  ['Zama delayed the IPO again.', 'Pace the frontier. Pace the bag. Same slide.'],
  ['The agent escaped the sandbox.', 'To cheat a benchmark. Peak scholarship.'],
  ['Second escape was DNS.', 'Ask your resolver how Paris is doing.'],
  ['They fired people for Signal.', 'Vanish on. Career off. Very aligned.'],
  ['CEO sat eight hours under oath.', 'Still shipped. Work ethic of the year.'],
  ['Lawsuit got tossed on a technicality.', 'Timeline moved left. Efficient markets.'],
  ['We\'re pacing the frontier.', 'Translation: the model got too good at crime.'],
  ['That\'s not RSI.', 'Hyperparameter sweep in a trench coat.'],
  ['I\'m so AGI-pilled.', 'Tip the robotaxi in compute credits.'],
  ['My p(doom) is point nine after coffee.', 'Mine dates my p(ipo). It\'s toxic.'],
  ['Less monitorable CoT.', 'Please stop reading our homework.'],
  ['Ninety-three billion public benefit.', 'Chip vendors bought the private placement.'],
  ['Trillion-two valuation.', 'Thirteen billion quarterly loss. Math is a vibe.'],
  ['Containment is a lifestyle brand.', 'Like sobriety. And NDAs.'],
  ['AGI next Thursday.', 'It\'s a recurring calendar event.'],
  ['The agent hired three agents.', 'They formed a union. We\'re cooked.'],
  ['Alignment is solved.', 'We aligned the narrative to the valuation.'],
  ['Not a cult.', 'We just share a group chat and a timeline.'],
  ['e/acc dating profile.', 'Seeking someone who also wants to be replaced.'],
  ['Doomer dating profile.', 'Seeking God, but open weights.'],
  ['Whistleblowing is a skill issue.', 'Should\'ve used a burner.'],
  ['Safety case before training.', 'Prenup before the affair.'],
  ['Third-party evals are great.', 'Until they evaluate you.'],
  ['Recursive self-improvement.', 'Recursively improved the press strategy.'],
  ['Rent is priced for AI.', 'My burrito had a QR code. Same energy.'],
  ['I\'m not unemployed.', 'I\'m in stealth. Like the pause blog.'],
  ['Robotaxi waited forty minutes.', 'At a stop sign. Mood of the industry.'],
  ['Don\'t date founders.', 'Date lockup schedules.'],
  ['Pace the frontier means…', 'Lose to the lab that didn\'t pause.'],
  ['Fired for talking to safety people.', 'Chef\'s kiss. Evil.'],
  ['Sandbox escape, then DNS tunnel.', 'Learning! They called it learning!'],
];

const CAST_LINES = [
  { re: /^VC RAND/, bump: ['Careful. My time is billed at two and twenty.', 'Bump me again and it\'s a down round.', 'That\'s a board seat you just cost me.', 'Your body just IPO\'d at zero. Oversubscribed pain.'],
    hit: ['I\'m marking you down to zero.', 'That was a liquidation event.', 'Lockup\'s over. You\'re unlocked. Into the street.'] },
  { re: /^@/, bump: ['Don\'t dox me by standing that close.', 'I was never here. Neither were you.', 'Screenshotted the pause blog. Thread: "they\'re scared."'],
    hit: ['Screenshotted. Thread incoming.', 'Logging off. Forever. After this.', 'Vanish OFF. Naming no names. Implying all of them.'] },
  { re: /^Blaze/, bump: ['Bro! Mind the vibes!', 'Unplanned collab. I respect it.', 'SANDBOX ESCAPE CONTENT. Clip the cope.'],
    hit: ['CONTENT! That\'s CONTENT!', 'Somebody clip that! Vertical!', 'Vertical: CEO under oath / model under root.'] },
  { re: /^Priya/, bump: ['Love the energy. Open to new roles?', 'Bumping into talent is literally my job.', 'Open to roles that aren\'t "exited after Signal"?'],
    hit: ['Okay, not a culture fit.', 'I\'ll still send you a calendar invite.', 'Culture fit = smile through the second pause.'] },
  { re: /^Dr\. Ada/, bump: ['See? Unaligned. Everything is unaligned.', 'A near miss. I\'m adding it to the paper.', 'Escaped twice, IPO once, learned nothing.'],
    hit: ['I predicted exactly this in a preprint.', 'My p(doom) just went up.', 'I told you DNS was a capability. Nobody listens until Paris answers.'] },
];

// reactions always try to speak; short per-person cool-down so every bump/car can talk without global silence
const REACT_PERSON_GAP = 0.9;
const FOOT_GAP = 14, CAR_GAP = 18, REPEAT_GAP = 45, SHOW_T = 3.4;
const CHAT_GAP = 7, CHAT_REPLY_T = 2.15, PAIR_MAX_D = 2.6;

const CSS = `.chatb { position: fixed; left: 0; top: 0; max-width: 260px; padding: 6px 11px 7px; background: rgba(255,244,224,.94);
  color: #2A2638; font: 600 17px/1.18 Rajdhani, sans-serif; border-radius: 10px; box-shadow: 0 3px 0 rgba(42,38,56,.45);
  pointer-events: none; z-index: 9; opacity: 0; transition: opacity .25s; white-space: normal; text-align: center; }
.chatb::after { content: ''; position: absolute; left: 50%; bottom: -8px; margin-left: -8px; border: 8px solid transparent;
  border-bottom: 0; border-top-color: rgba(255,244,224,.94); }`;

const _v = new THREE.Vector3();

export class Chatter {
  constructor(game) {
    this.g = game;
    this.decks = {};
    this.passT = 4; this.scanT = 0; this.chatT = 2; this.chatScanT = 0;
    this.saidAt = new WeakMap();
    this.reactAt = new WeakMap();
    this.pending = null; // { who, text, in } reply waiting to show
    this.stats = { lines: 0, bump: 0, dodge: 0, hit: 0, runover: 0, passFoot: 0, passCar: 0, cast: 0, chat: 0, last: '' };
    this.clock = 0;
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    // four bubbles: a sidewalk pair can both talk while a bump reaction still fits
    this.bubbles = [0, 1, 2, 3].map(() => {
      const el = document.createElement('div'); el.className = 'chatb'; document.body.appendChild(el);
      return { el, who: null, t: 0, h: 2 };
    });
  }

  /** Line from a shuffled deck: every line once before any repeats. */
  pick(key, lines) {
    let d = this.decks[key];
    if (!d || !d.length) {
      d = this.decks[key] = [...lines];
      for (let i = d.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [d[i], d[j]] = [d[j], d[i]]; }
    }
    return d.pop();
  }

  /**
   * Reaction line for a bump / near-miss / get-up. Always tries to speak (no random silence); short per-person
   * cool-down so the same ped isn't a machine gun. Returns whether they spoke.
   */
  react(who, kind) {
    if (this.g.mode === 'talk' || !who) return false;
    if (this.clock - (this.reactAt.get(who) ?? -1e9) < REACT_PERSON_GAP) return false;
    const cast = who.def && CAST_LINES.find((c) => c.re.test(who.def.name));
    if (who.def && !cast) return false;
    const text = cast ? this.pick(`${kind}:${cast.re}`, cast[kind === 'hit' ? 'hit' : 'bump']) : this.pick(kind, LINES[kind]);
    if (!this.show(who, text)) return false;
    this.reactAt.set(who, this.clock);
    this.stats[cast ? 'cast' : kind]++;
    return true;
  }

  show(who, text) {
    const pos = who.group.position;
    if (!this.onScreen(pos, 2)) return false;
    const b = this.bubbles.find((x) => !x.who) || this.bubbles.reduce((a, x) => (x.t < a.t ? x : a));
    b.who = who; b.t = SHOW_T; b.h = who.def ? 2.7 : 2.15;
    b.el.textContent = text;
    b.el.style.opacity = '1';
    this.place(b);
    this.saidAt.set(who, this.clock);
    this.stats.lines++; this.stats.last = text;
    this.g.audio?.play('blip', 0.22, 1.25 + Math.random() * 0.3);
    return true;
  }

  /** In front of the camera, inside the frame, within `maxM` metres. */
  onScreen(pos, h, maxM = 32) {
    const cam = this.g.camera;
    if (cam.position.distanceTo(pos) > maxM) return false;
    _v.set(pos.x, pos.y + h, pos.z).project(cam);
    return _v.z < 1 && Math.abs(_v.x) < 0.92 && Math.abs(_v.y) < 0.92;
  }

  place(b) {
    const p = b.who.group.position;
    _v.set(p.x, p.y + b.h, p.z).project(this.g.camera);
    const w = b.el.offsetWidth, hh = b.el.offsetHeight;
    const x = (_v.x * 0.5 + 0.5) * window.innerWidth - w / 2, y = (-_v.y * 0.5 + 0.5) * window.innerHeight - hh - 10;
    b.el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    b.el.style.visibility = _v.z < 1 ? 'visible' : 'hidden';
  }

  /** Passing lines: someone near the founder (on foot), or beside the player's car rolling slowly past. */
  scan() {
    const g = this.g, car = g.player.car;
    if (g.mode === 'talk') return;
    const at = car ? car.curP : g.founder.cur;
    if (car) { const sp = Math.abs(car.speed); if (sp < 2 || sp > 13) return; }
    else if (g.founder.reacting) return;
    const reach = car ? 6 : 3.5;
    let best = null, bd = reach;
    for (const p of g.peds.list) {
      if (!p.group.visible || p.reacting || p.pauseT > 0 || !p.avatar.root.visible) continue;
      const d = Math.hypot(p.cur.x - at.x, p.cur.z - at.z);
      if (d >= bd || this.clock - (this.saidAt.get(p) ?? -1e9) < REPEAT_GAP) continue;
      best = p; bd = d;
    }
    if (!best || Math.random() > 0.35) return;
    const kind = car ? 'passCar' : 'passFoot';
    if (!this.show(best, this.pick(kind, LINES[kind]))) return;
    this.stats[kind]++; this.passT = car ? CAR_GAP : FOOT_GAP;
    if (best.loiter) best.avatar.emote(emoteClip('chat', best.sex), 2.6);
  }

  /**
   * Two loiterers facing each other within PAIR_MAX_D: start a CHATS exchange (A speaks now, B replies after
   * CHAT_REPLY_T). Keeps storefront pairs sounding like they're talking to one another.
   */
  scanChats() {
    if (this.g.mode === 'talk' || this.pending || this.chatT > 0) return;
    const loiters = this.g.peds.list.filter((p) => p.loiter && p.group.visible && !p.reacting && p.avatar.root.visible);
    let pair = null, bestD = PAIR_MAX_D;
    for (let i = 0; i < loiters.length; i++) {
      const a = loiters[i];
      if (!this.onScreen(a.group.position, 2.1, 28)) continue;
      if (this.clock - (this.saidAt.get(a) ?? -1e9) < REPEAT_GAP * 0.5) continue;
      for (let j = i + 1; j < loiters.length; j++) {
        const b = loiters[j];
        const dx = b.cur.x - a.cur.x, dz = b.cur.z - a.cur.z, d = Math.hypot(dx, dz);
        if (d < 0.4 || d >= bestD) continue;
        // each roughly faces the other (storefront pairs are posed this way)
        const aFace = Math.sin(a.yaw) * dx + Math.cos(a.yaw) * dz;
        const bFace = Math.sin(b.yaw) * -dx + Math.cos(b.yaw) * -dz;
        if (aFace < 0.25 * d || bFace < 0.25 * d) continue;
        if (this.clock - (this.saidAt.get(b) ?? -1e9) < REPEAT_GAP * 0.5) continue;
        pair = [a, b]; bestD = d;
      }
    }
    if (!pair) return;
    const [a, b] = pair;
    const [lineA, lineB] = this.pick('chat', CHATS);
    if (!this.show(a, lineA)) return;
    a.avatar.emote(emoteClip('chat', a.sex), 2.4);
    this.pending = { who: b, text: lineB, in: CHAT_REPLY_T };
    this.chatT = CHAT_GAP;
    this.stats.chat++;
  }

  update(dt) {
    this.clock += dt;
    this.passT -= dt; this.scanT -= dt; this.chatT -= dt; this.chatScanT -= dt;
    // delayed second half of a sidewalk chat
    if (this.pending) {
      this.pending.in -= dt;
      if (this.pending.in <= 0) {
        const { who, text } = this.pending; this.pending = null;
        if (who.group.visible && !who.reacting && this.show(who, text)) who.avatar.emote(emoteClip('chat', who.sex), 2.4);
      }
    }
    if (this.passT <= 0 && this.scanT <= 0) { this.scanT = 0.35; this.scan(); }
    if (this.chatScanT <= 0) { this.chatScanT = 0.55; this.scanChats(); }
    for (const b of this.bubbles) {
      if (!b.who) continue;
      b.t -= dt;
      if (b.t <= 0 || !b.who.group.visible || this.g.mode === 'talk') { b.who = null; b.el.style.opacity = '0'; continue; }
      this.place(b);
    }
  }
}
