---
name: preview-in-eye
description: Shows a website, HTML page or running dev server in Eye, Conjunct's built-in browser. Use it whenever the user wants to see, preview, open or check a web page you made or changed.
---

# Show a page in Eye

1. Finish the page first. For a plain HTML page, use relative links to its styles, scripts and pictures (`css/style.css`, not `/css/style.css` or `C:\...`).
2. If the project has a dev server (for example `npm run dev`), start it in the background without its own "open browser" option, and wait until it prints its address.
3. End your reply with this block. One line, nothing else in it:

   ```vision-preview
   index.html
   ```

   Use the path of the `.html` file inside the project, or the address of the dev server, such as `http://localhost:5173`.
4. Conjunct opens it beside the chat and loads it again each time you send the block, so send it after every change the user should see.

Never open pages with `start`, `Start-Process`, `Invoke-Item`, `explorer`, or by starting Edge, Chrome, Firefox or another browser. Don't ask the user to open the file by hand.
