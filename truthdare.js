// Truth or Dare questions: a big built-in list PLUS fresh ones fetched online, and a chat never gets the same one twice in a row.
//  - each chat has a shuffled "bag" of the built-in questions; one is drawn at a time and the bag is only refilled once it is empty
//  - about 6 in 10 requests try an online source first (2.5 second limit); if it fails or repeats, the built-in bag answers
//  - what a chat saw recently is remembered (in memory only) so an online repeat is skipped too
const TRUTHS = [
  'What is your biggest fear?', 'Who was your first crush?', 'What is a secret you never told anyone?', 'What is the most embarrassing thing you have done?',
  'What is the worst lie you have ever told?', 'Which of your habits annoys people the most?', 'What is the last thing you searched on your phone?', 'Have you ever pretended to be sick to skip something? What was it?',
  'What is the silliest thing you are afraid of?', 'Who in this chat would you trust with your phone for a day?', 'What is the most childish thing you still do?', 'What is the longest you have gone without a bath?',
  'What song do you secretly love but never admit?', 'What was your most awkward moment at school?', 'Have you ever cheated in an exam? How?', 'What is the worst gift you have ever received?',
  'Which app do you waste the most time on?', 'What is one thing you wish you could change about yourself?', 'What is the weirdest dream you remember?', 'Who was the last person you stalked on social media?',
  'What is the most money you have wasted on something silly?', 'What would you do if you were invisible for a day?', 'What is the biggest mistake you have made this year?', 'Have you ever ghosted someone? Why?',
  'What is your most embarrassing nickname?', 'What is the pettiest reason you stopped talking to someone?', 'What food could you never give up?', 'What is something you pretend to like but actually hate?',
  'Have you ever laughed at the wrong moment? What happened?', 'What is the most trouble you have ever been in?', 'If you had to delete one app forever, which would it be?', 'What is the worst thing you have said to a friend?',
  'What is a rule you break all the time?', 'Who here do you think is the funniest?', 'What is your guilty pleasure TV show or anime?', 'What is the most embarrassing thing in your phone gallery?',
  'Have you ever sent a message to the wrong person? What was it?', 'What is the hardest you have ever cried and why?', 'What is one thing you would never do for a million dollars?', 'What do you do when nobody is watching?',
  'What is your worst habit when eating?', 'Have you ever broken something and blamed someone else?', 'What is the most embarrassing thing your parents have caught you doing?', 'What is a talent you have that nobody knows about?',
  'Which teacher or boss did you dislike the most and why?', 'What is the longest you have gone without sleeping?', 'What is your biggest regret so far?', 'What lie did you believe for too long as a kid?',
  'What would your last meal be?', 'Who is the person you text the most?', 'What is the most spontaneous thing you have done?', 'What is a secret talent you wish you had?',
  'Have you ever pretended not to see a message? Whose?', 'What is the worst haircut or outfit you have ever worn?', 'What is the most embarrassing thing you have said in your sleep or been told you did?', 'What do you think about when you cannot sleep?',
  'What is one thing you would change about your life right now?', 'If you could swap lives with anyone here for a day, who and why?', 'What is the most annoying thing a friend has done to you?', 'What is the biggest risk you have ever taken?',
  'What is a movie scene that made you cry?', 'What is the most embarrassing thing you have done in public?', 'Have you ever lied about your age?', 'What is the first thing you do when you wake up?',
  'What is your most irrational fear?', 'What is the nicest thing someone has done for you?', 'What is something you are proud of but never talk about?', 'What is the most useless thing you own?',
  'What is the worst food you have ever eaten?', 'Have you ever walked into the wrong room, class or toilet? Tell the story.', 'What is the funniest thing that has happened to you at a wedding or party?', 'What is your biggest turn-off in a person?',
  'What is the most embarrassing song on your playlist?', 'Have you ever taken something that was not yours?', 'What is the worst advice you have ever followed?', 'Which celebrity do you think you look like?',
  'What is the most embarrassing thing you have posted online?', 'What is the longest you have worn the same clothes?', 'What would you do with one day of absolute power?', 'What is your most unpopular opinion?',
  'What is something you are secretly bad at?', 'Have you ever eaten food that fell on the floor?', 'What was your biggest fail in the kitchen?', 'What is a childhood memory that still makes you laugh?',
  'What is the weirdest thing you have ever eaten?', 'What is something you have lied about on your CV or profile?', 'Who was your worst roommate or seatmate and why?', 'What is the biggest thing you have kept from your parents?',
  'What is your go-to excuse when you are late?', 'What is the most awkward date or meeting you have had?', 'What is one thing about you that would surprise everyone here?', 'What is a small thing that makes you instantly angry?',
  'What is the most expensive thing you have ever broken?', 'What is one thing you want to do before you turn 30?', 'If your life was a movie, what would the title be?', 'What is the worst thing you have done to get out of trouble?',
  'What is your favourite thing about the person who dared you?', 'Who is the most famous person you have met?', 'What is the one thing you would take to a lonely island?', 'What is the biggest compliment you have ever received?',
  'When did you last cry in front of someone?', 'What is your most used emoji and what does it say about you?', 'What is the longest crush you have had?', 'Have you ever been caught talking to yourself? What were you saying?'
]
const DARES = [
  'Send a voice note singing your favorite song.', 'Change your name to Gideon Fan for 10 minutes.', 'Text your last contact: I am using Gideon bot.', 'Send a random sticker in this chat.',
  'Send a voice note saying a tongue twister three times fast.', 'Post your best selfie face in this chat.', 'Type your next 3 messages with your eyes closed.', 'Talk in rhymes for the next 5 messages.',
  'Send a voice note imitating an animal of the group’s choice.', 'Do 15 push-ups and send proof by voice note counting.', 'Change your profile picture to a funny face for 1 hour.', 'Send the last photo in your gallery (if it is safe to share).',
  'Say the alphabet backwards in a voice note.', 'Write a 4-line poem about the person above you in the chat.', 'Send a voice note doing your best evil laugh.', 'Speak only in questions for the next 5 minutes.',
  'Describe your day using only emojis.', 'Compliment everyone in this chat, one by one.', 'Send a voice note reading the last message you received in a dramatic voice.', 'Change your status to “I lost a dare” for 30 minutes.',
  'Do your best dance and describe it in 3 lines.', 'Send a screenshot of your most used app screen time.', 'Sing the chorus of any song, only humming.', 'Make up a slogan for this group and send it.',
  'Write a message using only the first letters of the alphabet, in order, as the start of each word.', 'Tell a joke. If nobody laughs, tell another one.', 'Send a voice note saying “I love Gideon bot” in 3 different accents.', 'Let the group pick a word and use it in every message for 10 minutes.',
  'Send a voice note whispering a secret that is not really a secret.', 'Take a picture of something blue near you and send it.', 'Speak like a news reporter and announce what you are doing right now.', 'Make a funny face and describe how it felt.',
  'Write your name with your elbow and send a picture.', 'Send the 5th photo in your gallery (if it is safe to share).', 'Tell the group your most embarrassing username you ever had.', 'Put your phone down and recite the last thing you ate, in detail.',
  'Say “I am the champion” in your loudest voice note.', 'Do a 20-second plank and send a voice note when done.', 'Send a voice note counting to 20 as fast as you can.', 'Try to lick your elbow and tell us if you succeeded.',
  'Pretend to be a robot for the next 5 messages.', 'Reply to the next 3 messages only in capital letters.', 'Write a short love letter to your favorite food.', 'Share the oldest photo you have saved (if safe to share).',
  'Make up a handshake and describe it step by step.', 'Send your best impression of a famous person by voice note.', 'Hold your breath for 20 seconds and report back.', 'Say a sentence in a language you do not speak.',
  'Draw something with your eyes closed and send the picture.', 'Send a voice note saying goodnight like a movie villain.', 'Change your name to “Dare Loser” for 15 minutes.', 'Show the group the last emoji you used and explain why.',
  'Write a 3-word story and ask others to continue it.', 'Spin around 10 times and tell us how you feel.', 'Send a voice note of you laughing for 10 seconds straight.', 'Tell the group one thing you are grateful for today.',
  'Describe the person who dared you using exactly 3 words.', 'Balance something on your head for 10 seconds and send a photo.', 'Imitate the sound of your alarm clock in a voice note.', 'Write the name of every person in this group in one message, with an emoji for each.',
  'Eat a spoonful of something weird from your kitchen and report back.', 'Do the moonwalk and describe it.', 'Say the name of 10 countries in 15 seconds in a voice note.', 'Type with your nose for the next message.',
  'Pretend you are a waiter and take everyone’s order in this chat.', 'Reveal your most recent search without deleting it (if safe to share).', 'Send a voice note rapping about your day.', 'Make a sentence where every word starts with the same letter.',
  'Act like a cat for the next 3 messages (meow allowed).', 'Describe your dream house in 20 words.', 'Send a voice note convincing us that pineapple belongs on pizza (or not).', 'Share a childhood photo (if you have one and it is safe to share).',
  'Introduce yourself like you are a superhero.', 'Say “Gideon is the best bot” 5 times in different voices.', 'Do a silly walk across the room and tell us how it went.', 'Write a message to your future self in 2 lines.',
  'Tell the funniest story you know in under 30 seconds (voice note).', 'Send a thumbs-up photo from a weird angle.', 'Name 5 things you can see right now, in a voice note, as fast as you can.', 'Whisper everything you say for the next 5 minutes.',
  'Create a hashtag about yourself and send it.', 'Call a family member and say “I love you” (or send a voice note to them) and tell us how they replied.', 'Pick a random contact and send them a funny emoji with no context.', 'Do your best “model walk” and describe it.',
  'Send a voice note doing a countdown like a rocket launch.', 'Make up a new word and define it.', 'Tell us the funniest thing in your chat list right now (no names).', 'Close your eyes and type “I can type blind” without mistakes.',
  'Describe your favorite movie using only emojis and let us guess.', 'Send a voice note singing the national anthem of any country.', 'Say something nice about someone you had an argument with.', 'Draw a self-portrait in 30 seconds and send it.',
  'Send the first thing you can see on your left, as a photo.', 'Write a motivational quote in the style of a movie trailer.', 'Challenge someone in this chat to a staring contest and report who won.', 'Give the most dramatic apology to an inanimate object.'
]

const bags = new Map() // `${chat}:${kind}` -> [indexes left]
const recent = new Map() // `${chat}:${kind}` -> [last questions]
const MAX_CHATS = 400
const norm = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

function shuffled(n) {
  const a = Array.from({ length: n }, (_, i) => i)
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}
function remember(key, text) {
  const list = recent.get(key) || []
  list.push(norm(text))
  while (list.length > 60) list.shift()
  recent.delete(key)
  recent.set(key, list)
  if (recent.size > MAX_CHATS) recent.delete(recent.keys().next().value)
}
const seen = (key, text) => (recent.get(key) || []).includes(norm(text))

function fromBag(chat, kind) {
  const pool = kind === 'truth' ? TRUTHS : DARES
  const key = `${chat}:${kind}`
  let bag = bags.get(key)
  if (!bag || !bag.length) {
    bag = shuffled(pool.length)
    // do not start a new round with what was just asked
    const last = (recent.get(key) || []).slice(-1)[0]
    if (last && norm(pool[bag[bag.length - 1]]) === last) bag.unshift(bag.pop())
  }
  const text = pool[bag.pop()]
  bags.delete(key)
  bags.set(key, bag)
  if (bags.size > MAX_CHATS) bags.delete(bags.keys().next().value)
  return text
}

// online sources: each returns a question string or throws
const ONLINE = {
  truth: [
    async () => (await getJson('https://api.truthordarebot.xyz/v1/truth?rating=pg13')).question,
    async () => (await getJson('https://api.truthordarebot.xyz/api/truth')).question
  ],
  dare: [
    async () => (await getJson('https://api.truthordarebot.xyz/v1/dare?rating=pg13')).question,
    async () => (await getJson('https://api.truthordarebot.xyz/api/dare')).question
  ]
}
async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(2500), headers: { 'user-agent': 'gideon-bot' } })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  return res.json()
}
const clean = (q) => (typeof q === 'string' && q.trim().length >= 8 && q.length <= 300 ? q.trim() : null)

async function next(chat, kind) {
  const key = `${chat}:${kind}`
  if (Math.random() < 0.6) {
    for (const source of ONLINE[kind]) {
      try {
        const q = clean(await source())
        if (q && !seen(key, q)) {
          remember(key, q)
          return q
        }
      } catch {}
    }
  }
  const q = fromBag(chat, kind)
  remember(key, q)
  return q
}

module.exports = { next, TRUTHS, DARES, _fromBag: fromBag }
