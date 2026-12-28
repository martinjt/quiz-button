# Quiz button

A live quiz buzzer. Phones are the buttons, the TV shows who was fastest, and you run it from your laptop or phone. No accounts.

## How it works

1. Open the site and choose **Create quiz**. You land on the quiz master page. Keep its link: it is the only way back to the controls.
2. Put the TV view up with **Cast to TV** or **Open TV view**. It shows a QR code and a four-letter code.
3. Players scan the code, type a name and get a big button. A cookie remembers them, so a refresh or a locked phone does not lose their place or score.
4. Press **Start question**. Every button goes live and the fastest player gets to answer.
5. Mark it **Correct** (one point) or **Wrong** (that player sits out and the buzzers reopen for everyone else).

You can write questions and answers in advance to show them on the TV, or read your own out loud.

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
| `PUBLIC_URL` | the address in the browser | Address used in the QR code |
| `DATA_DIR` | `./data`, or `/data` in Docker | Where running quizzes are saved so a restart does not lose them |

- Run **one instance**. Quizzes live in that process's memory, with a snapshot on disk.
- Your proxy should set `X-Forwarded-Proto` so the player cookie is marked secure.
- Quizzes are deleted after 48 hours without activity.

## Chromecast

**Cast to TV** works in Chrome on a computer, over https. Anywhere else, open the TV view in Chrome and choose Cast from its menu, or open `/tv/CODE` in the TV's own browser. If the TV is silent, click once on the TV view to allow sound.

## Who counts as fastest

Ranking by which message arrives first would favour whoever has the best wifi. Instead the server measures each phone's round trip and subtracts it (up to 250 ms), so players are compared on reaction time. After the first buzz it waits only as long as a faster one could still be on its way.

## No authentication

Anyone with a quiz's code can join it or watch the TV view. Controls need the long key in the quiz master link. Anyone who can reach the site can create a quiz.

One browser is one player, so to try it alone use a private window or a second device.
