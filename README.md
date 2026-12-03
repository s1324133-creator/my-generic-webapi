# ことばの工房

OpenAI APIで生成したJSONを使うWebアプリです。トップページからダジャレジェネレーターとITパスポートクイズを開けます。

## ダジャレジェネレーター

キーワードと生成数を指定すると、キーワードを含むダジャレ文と、言葉の掛け方の説明を生成して表示します。生成したダジャレは、ボタンから共有掲示板へ投稿できます。掲示板では投稿へのコメントと1〜5つ星の評価ができ、評価者はブラウザーごとの匿名IDで区別されます。評価者IDはサーバー発行のCookieに保存され、各ブラウザーの評価は独立して記録されます。投稿の本文・説明・キーワード・名前・コメントを検索でき、お気に入りに保存した投稿だけを表示することもできます。お気に入りはブラウザー内に保存されます。隔週ランキングには直近14日間に受けた評価の平均と件数を集計し、平均評価、評価数の順で上位5件を表示します。掲示板はサーバー上に保存され、同じサーバーにつながるユーザー間で共有されます。

## 起動方法

```bash
npm install
npm start
```

ブラウザーで `http://localhost:8080` を開きます。OpenAI APIキーは `.env.local` に設定してください。

```env
OPENAI_API_KEY=your_openai_api_key_here
PORT=8080
```

## 仕組み

- `public/dajare.html` と `public/dajare.css`: ダジャレ生成画面
- `prompt.md`: ダジャレの生成指示とJSON形式
- `quiz-prompt.md` と `public/quiz.html`: 既存クイズ用の指示と画面
- `server.js`: `/api/` のリクエストを受け取り、OpenAI APIに接続。`/api/dajare-board` で共有掲示板、コメント、評価、ランキングを読み書きする
- `data/dajare-board.json`: 掲示板の投稿データ（最大300件）

画面は `/api/` に `app: "dajare"` とキーワード、生成数を送ります。OpenAIにはJSONオブジェクトを返すよう指定し、サーバー側で `JSON.parse()` を実行して `{ "data": [...] }` の配列を画面に返します。クイズ画面は `app` を省略し、クイズ用プロンプトを使います。

## API

`POST /api/`

```json
{
  "app": "dajare",
  "title": "カレーのダジャレ",
  "keyword": "カレー",
  "count": 3
}
```

応答例:

```json
{
  "title": "カレーのダジャレ",
  "data": [
    {
      "text": "カレーを食べたら、彼（かれ）も華麗に元気になった。",
      "wordplay": "「カレー」と「彼」、「華麗」の音を掛けています。"
    }
  ]
}
```

ダジャレのキーワードは1〜15文字、生成数は1〜5個です。

掲示板の投稿はサーバーの `data/dajare-board.json` に最大300件保存されます。公開環境では、このファイルを永続ディスク上に置いてください。サーバーのファイルシステムが再起動時に初期化される環境では、掲示板の投稿も消去されます。

掲示板APIは `GET /api/dajare-board`、`POST /api/dajare-board`、`POST /api/dajare-board/:postId/comments`、`PUT /api/dajare-board/:postId/rating` を提供します。コメントは投稿ごとに最大100件保存されます。
