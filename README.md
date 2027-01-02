# Thingamaquiz

A live quiz buzzer. Phones are the buttons, the TV shows who was fastest, and you run it from your laptop or phone. No accounts.

![A question on the TV with everyone playing along the bottom](docs/screenshots/tv-question.png)

## How it works

1. Open the site and choose **Create quiz**. You land on the quiz master page. Your browser remembers the quiz, so the home page lists it under **Your quizzes**. To run it from another device, keep the quiz master link.
2. Put the TV view up with **Cast to TV** or **Open TV view**. It shows a QR code and a four-letter code.
3. Players scan the code, type a name, take a photo or pick an avatar if they like, choose a buzzer noise and get a big button. A cookie remembers them, so a refresh or a locked phone does not lose their place or score. Tapping their name between questions changes it.
4. Press **Start question**. Every button goes live and the fastest player gets to answer. Everyone else can still buzz, and the TV and quiz master page list who buzzed and how fast.
5. Mark it **Correct** (one point) or **Wrong** (that player sits out and the buzzers reopen for everyone else).

While a question is live, the TV shows it with everyone playing along the bottom.

## Screens

### On the TV

The background colour tells the room what is happening.

<table>
  <tr>
    <td align="center" width="50%"><img src="docs/screenshots/tv-lobby.png" alt="TV lobby with a large QR code and the names of players who have joined"><br>Waiting for players</td>
    <td align="center" width="50%"><img src="docs/screenshots/tv-buzzed.png" alt="TV showing who buzzed first, next to a leaderboard of everyone who has buzzed and their times"><br>Someone buzzed</td>
  </tr>
</table>

<table>
  <tr>
    <td align="center" width="50%"><img src="docs/screenshots/tv-correct.png" alt="TV showing who got the point, the answer and the scores"><br>Correct answer</td>
    <td align="center" width="50%"><img src="docs/screenshots/tv-final.png" alt="TV showing the winner and the final scores"><br>Final scores</td>
  </tr>
</table>

<table>
  <tr>
    <td align="center" width="50%"><img src="docs/screenshots/tv-round.png" alt="TV introducing round 2 of 3, Art and music"><br>Starting a round</td>
    <td align="center" width="50%"><img src="docs/screenshots/tv-round-end.png" alt="TV showing who won the round and the scores so far"><br>End of a round</td>
  </tr>
</table>

#### Themes

Under **TV and invites**, choose a **TV theme**: Classic, Christmas, New Year, Valentine's Day, Easter, Halloween or Birthday. It changes the colours and decorations on every open TV view straight away, even mid-question. Decorations hold still on devices set to reduce motion.

![A question on the TV in the Christmas theme, with fairy lights and falling snow](docs/screenshots/tv-christmas.png)

#### Celebrations

- **A correct answer** fires a cannon from each side of the TV.
- **The end of the quiz** fires them three times, with a finale, as long as somebody scored.
- **The phone** of whoever got the point, or won, joins in.

Each theme has its own:

| Theme | Cannons fire | Finale |
| --- | --- | --- |
| Classic | Confetti, streamers and stars | Fireworks |
| Christmas | Snowflakes, baubles and presents | Santa's sleigh, dropping presents |
| New Year | Gold confetti from champagne bottles | A bigger firework display |
| Valentine's Day | Hearts and flowers | Heart-shaped fireworks |
| Easter | Painted eggs and flowers | Bunnies hopping past |
| Halloween | Bats, sweets and pumpkins | Ghosts and a swarm of bats |
| Birthday | Confetti, streamers and stars | A balloon release |

Starting the next question clears the screen at once. Devices set to reduce motion do not show celebrations.

![Santa's sleigh dropping presents behind the winner's name](docs/screenshots/tv-celebration.png)

### On players' phones

<table>
  <tr>
    <td align="center" width="20%"><img src="docs/screenshots/player-join.png" alt="Phone form for joining, with a photo button and 16 animal avatars to pick from"><br>Join</td>
    <td align="center" width="20%"><img src="docs/screenshots/player-waiting.png" alt="Phone with a grey button waiting for a question"><br>Waiting</td>
    <td align="center" width="20%"><img src="docs/screenshots/player-live.png" alt="Phone with a live red button"><br>Live</td>
    <td align="center" width="20%"><img src="docs/screenshots/player-first.png" alt="Phone telling the player they were first"><br>First</td>
    <td align="center" width="20%"><img src="docs/screenshots/player-beaten.png" alt="Phone telling the player they were third and how fast they were"><br>Beaten to it</td>
  </tr>
</table>

### For the quiz master

![Quiz master page with the current answer, scores, question list and voice settings](docs/screenshots/quiz-master.png)

### Home page

![Home page with forms to join or run a quiz](docs/screenshots/home.png)

## Your quizzes

The home page lists the quizzes this browser runs, with a link back to the controls of each. The list lives in the browser's storage, so clearing site data empties it. Opening a quiz master link on another device adds it to the list there.

**Delete**, on the home page or the quiz master page, removes a quiz with its questions, players, scores and photos. Every connected phone and TV is told straight away, and any that were offline find out when they reconnect. It cannot be undone.

## Questions

Load a whole list on the quiz master page before you start, then press **Start question** to go through it in order. Paste it, or choose a `.txt` or `.csv` file:

```
Which planet is the largest? | Jupiter
What year did the first Chromecast go on sale? | 2013
```

Lines starting with `#` split the list into rounds:

```
# Space
Which planet is the largest? | Jupiter
# Art
Who painted Guernica? | Pablo Picasso
```

The question shows on the TV and on players' phones while it is being played. The answer is optional, and joins it on both once the question ends. CSV files use the first column for the question, the second for the answer and an optional third for the round and an optional fourth for a hint. You can also skip the list and read your own out loud.

### Hints

A question can have a hint, which only the quiz master sees at first. Add it with the question, or as the fourth column of a list, leaving the round empty if you do not need one:

```
Which planet is the largest? | Jupiter | | It has a big red spot
```

While the buzzers are live, **Show hint** puts it on the TV and on players' phones until the question ends. It is not read out, and cannot be shown while someone is answering, as it would only help them.

## Joining late

Players can join at any point until the quiz ends. The TV keeps the QR code and quiz code on screen between questions as well as during them. Someone who joins mid-question can buzz straight away, and starts on zero points.

## Rounds

A quiz can have up to 30 rounds, made by loading a list with headings or with **Add a round**. A round does not need written questions.

- Each round has its own tab on the quiz master page. New questions go in the round whose tab is open, and the tabs follow the quiz as you play.
- **Start round** introduces it on the TV by name. Then start its questions one at a time.
- **Finish round** shows who won the round, with the points each player gained next to their running total.
- You can start any round out of order, or play one again. Overall scores always carry on.

With just one round, none of this appears and you go straight to the questions.

## Buzzer noises

Everyone gets their own noise, which plays on the TV when they buzz first. Players are given a spare one as they join and can swap it for any other that is free, from air horn to whoopee cushion. Each noise belongs to one player at a time, and the list shows who has the rest. Removing a player frees theirs up.

The noises are recordings made with ElevenLabs sound effects. They are in `public/buzzers`, so running a quiz does not need a key or cost anything. To add one, add it to `public/buzzers.js`, describe it in `scripts/make-buzzers.js` and run `npm run buzzers` with `ELEVENLABS_API_KEY` set. To make some again, name them: `npm run buzzers -- cow dog`. If there are more players than noises, the latecomers share a plain buzz.

Browsers may block sound until someone clicks on the TV view. The quiz master page tells you if that is the case.

## Reading questions out

Set `ELEVENLABS_API_KEY` and a **Question voice** panel appears on the quiz master page. Pick a voice from your ElevenLabs account, a delivery (such as quiz master, happy, inquisitive or dramatic) and a pace. Each round is introduced and each question read out on the TV as you start it, and **Read it out again** replays it. Someone buzzing cuts it off.

The buzzers stay shut while a question is read out, and open as soon as the TV finishes. **Open the buzzers now** on the quiz master page skips the rest. If there is nothing to hear (no TV view open, its sound is blocked, or the audio could not be made) they open straight away. A replay leaves them as they are.

- The key needs access to text to speech and to listing voices. It never leaves the server.
- **Make all audio** (or **Make the missing 5**, if some are done) in the Questions panel generates every question in advance. Each question shows whether it has audio, with buttons to listen to it on the quiz master page and to make a new take. **Remake all** replaces the lot.
- ElevenLabs plans limit how many requests can run at once. If that limit is hit, the quiz waits and tries again for a few seconds before reporting it.
- Choose **Random for each question** to mix voices up, and tick the ones to pick from (none ticked means all of them). Every voice gets a turn before any is used again. Each question keeps its voice, so replays and audio made in advance still match. Changing the ticks only changes questions that have no audio yet, or whose voice you unticked.
- Changing the voice, delivery or pace needs new audio. The old clips are kept, so changing back is free.
- Without that, the next question is still generated ahead of time so there is no pause. Replays are free, and clips are kept in `DATA_DIR` so they survive a restart. The oldest go once there are 1,000.
- The site has no login, so anyone who can reach it can use the voice. `ELEVENLABS_DAILY_CHARACTERS` caps what that can cost you.

## The quiz assistant

Set `LLM_MODEL` and a **Quiz assistant** panel appears on the quiz master page. Ask it to write a quiz, add or reword questions and hints, put them in a new order, or sum the quiz up. Changes appear in the question list as it makes them.

- It works with any service that has an OpenAI-compatible chat completions API with tool calling: OpenAI itself, a proxy such as LiteLLM, or a model you run yourself with Ollama or vLLM. Set `LLM_BASE_URL` to its address, including `/v1`.
- Each quiz has its own conversation. It is kept in `DATA_DIR`, so it survives a restart, and is deleted with the quiz. The model is sent the most recent part of it, along with the quiz as it is now.
- Set `SEARCH_API_KEY` to let it search the web for facts, using Perplexity's Search API. To go through LiteLLM instead, set `SEARCH_URL` to its search endpoint, such as `https://litellm.example.com/v1/search/perplexity-search`, and `SEARCH_API_KEY` to your LiteLLM key. It can search up to 10 times for each request.
- It can read web pages, such as lyrics, scripts and articles. Long pages are split into parts, and it can jump to the passages around particular words. Pages that only appear once their JavaScript has run cannot be read.
- If your model can see pictures, set `LLM_VISION` to `true` to let it look at the ones on those pages. Quizzes cannot show pictures, so this only helps it write questions.
- It all runs on the server. Browsers never see the keys, only what was said, and only the quiz master sees that.
- It cannot run code or read files. It has a fixed set of tools, in `tools.js` and `agent.js`, that search the web, read pages or edit the quiz it belongs to.
- It can only open links you gave it, or that came from a search or another page. It refuses any address that leads to a private network, including through DNS or a redirect, so nobody can use it to look around yours. `READER_ALLOW_PRIVATE` turns that off.
- What you ask, and the quiz's questions and answers, go to the service you chose. Players' names, photos and scores do not. Searches go to the search service.
- The site has no login, so anyone who can reach it can use the assistant. `LLM_DAILY_TOKENS`, `SEARCH_DAILY_LIMIT` and `READER_DAILY_LIMIT` cap what that can cost you. The counts start again if the server restarts, so set a spending limit with the provider too.
- It can get facts wrong, so check the answers before you play.

## Writing quizzes with an AI agent

The site is also an [MCP](https://modelcontextprotocol.io) server, at `/mcp`. An agent can create quizzes with rounds and questions, and edit them later. It cannot run a quiz or delete one.

```sh
claude mcp add --transport http quiz https://quiz.example.com/mcp
```

Then ask for something like "make a Christmas quiz with three rounds of ten questions". The agent gives you the quiz master link.

- Connecting needs no login. Creating a quiz returns its code and a **token**, and reading or editing the quiz needs both.
- The token is the key in the quiz master link, `/host/CODE#TOKEN`. Give an agent that link to let it edit a quiz you made yourself.
- Edits appear on the quiz master page straight away. A question already on screen stays as it is until it is played again.
- If the quiz has a voice, edits can make new audio for the next question, as they do on the quiz master page.
- Quizzes are still deleted after 48 hours without activity. Editing one restarts the clock.

## Run it

```sh
npm install
npm start        # http://localhost:3000
npm test
```

Phones cannot reach `localhost`, so open the site using your computer's network address (for example `http://192.168.1.20:3000`) and the QR code will use it too.

## Deploy it

```sh
PUBLIC_URL=https://quiz.example.com docker compose up -d --build
```

Any host that runs a container and allows WebSockets will do. Put it behind https: phones only stay awake, and the Cast button only appears, on a secure address.

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on (with Compose, the port on the host) |
| `PUBLIC_URL` | the address in the browser | Address used in the QR code. It can include a path, such as `https://example.com/quiz`: have the proxy pass the path through |
| `ELEVENLABS_API_KEY` | none | Turns on reading questions out |
| `ELEVENLABS_DAILY_CHARACTERS` | `20000` | Most characters to send to ElevenLabs in a day |
| `ELEVENLABS_MODEL` | `eleven_v4` | Speech model. Use a v3 or v4 model, as the deliveries rely on their audio tags |
| `LLM_MODEL` | none | Turns on the quiz assistant, using this model |
| `LLM_BASE_URL` | `https://api.openai.com/v1` | The OpenAI-compatible service to use |
| `LLM_API_KEY` | none | Key for that service, if it needs one |
| `LLM_DAILY_TOKENS` | `1000000` | Most tokens the assistant can use in a day, counting what it reads and writes |
| `SEARCH_API_KEY` | none | Lets the assistant search the web |
| `SEARCH_URL` | `https://api.perplexity.ai/search` | Full address of the search endpoint, which must use Perplexity's format. Setting it turns search on even without a key |
| `SEARCH_DAILY_LIMIT` | `200` | Most web searches in a day |
| `READER_DAILY_LIMIT` | `200` | Most pages and pictures to open in a day |
| `READER_ALLOW_PRIVATE` | none | Set to `true` to let the assistant open addresses on your own network, on any port. Only do this if you trust everyone who can reach the site |
| `LLM_VISION` | none | Set to `true` if the model can see pictures |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | none | Sends OpenTelemetry traces here over OTLP/HTTP (usually port 4318) |
| `DATA_DIR` | `./data`, or `/data` in Docker | Where running quizzes are saved so a restart does not lose them |

- Run **one instance**. Quizzes live in that process's memory, with a snapshot on disk.
- Your proxy should set `X-Forwarded-Proto` so the player cookie is marked secure.
- Quizzes and players' photos are deleted after 48 hours without activity, or when the quiz master deletes the quiz.
- Photos are shrunk on the phone before sending, which also strips location data. Anyone with a quiz's code can see them.

### Releases

Pushing a version tag runs the tests, then builds the image and publishes it to `ghcr.io/martinjt/thingamaquiz`:

```sh
git tag v1.0.0
git push origin v1.0.0
```

`v1.2.3` is published as `1.2.3`, `1.2` and `latest`. Every page shows the version in its corner, or `dev` if the image was not built from a tag.

## Chromecast

**Cast to TV** works in Chrome on a computer, over https. Anywhere else, open the TV view in Chrome and choose Cast from its menu, or open `/tv/CODE` in the TV's own browser. If the TV is silent, click once on the TV view to allow sound.

## Who counts as fastest

Ranking by which message arrives first would favour whoever has the best wifi. Instead the server measures each phone's round trip and subtracts it (up to 250 ms), so players are compared on reaction time. After the first buzz it waits only as long as a faster one could still be on its way. Buzzes after that go on the leaderboard but cannot change who won.

Times are shown to four decimal places. They are estimates, since the network delay varies by more than the last few digits.

## No authentication

Anyone with a quiz's code can join it or watch the TV view. Controls, and editing over MCP, need the long key in the quiz master link. Anyone who can reach the site can create a quiz.

One browser is one player, so to try it alone use a private window or a second device.
