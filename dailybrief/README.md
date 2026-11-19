# Daily Brief

A tiny blog with no framework and no build step: HTML, CSS, JS and Markdown posts.

## Run it on your computer

```
python -m http.server 8000
```

Then open http://localhost:8000. (Opening index.html by double-click won't work,
because browsers block loading the post files that way.)

## Write a new post

1. Create `posts/my-post.md` and write in Markdown. The file name is the slug:
   lowercase letters, numbers and dashes only.
2. Add an entry to `posts/index.json`:

   ```json
   {
     "slug": "my-post",
     "title": "My post",
     "date": "2026-11-20",
     "summary": "One line shown on the homepage."
   }
   ```

3. Check it at http://localhost:8000.
4. Publish:

   ```
   git add .
   git commit -m "new post: my post"
   git push
   ```

## Deploy (Cloudflare Pages, free)

Cloudflare dashboard → Workers & Pages → Create → Pages → Connect to Git → pick this repo.
Build command: none. Output directory: `/` (leave empty).
Then add `dailybrief.cc` under Custom domains.
