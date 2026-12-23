# Bananagrams Solver

Finds a grid that uses every one of your tiles, and lets you watch it being built.

1. Go here: https://bracketdash.github.io/bananagrams/
2. Type your tiles into **Your tiles**, such as `THESEWORDSAREFUN`. Anything that isn't a letter is left out.
3. If your group won't count some words, type them into **Words not allowed**, with commas or spaces between them.
4. Tap **Solve**, or press Enter in either box. The board fills in as the solver works, and says "Solved!" once every tile is in. Any tiles it can't place stay in a row under the board. Press Escape to stop a long search.

If no grid can use every tile, it says so: wait for the next peel, or dump a hard letter and try again. The two boxes are saved in your browser, and a solved board comes back too (the solver finds it again in a blink).

## Words

Words come from the `bananagrams` list, about 10,700 everyday words packed into `bananagrams.js` in this folder. It leaves out rude words, and dictionary oddities such as QI and ZA, so if your group allows those, a hand it can't solve may still have a grid.

## How it works

The word list is read into a compact letter tree. The solver lays down a word made from the tiles, then adds words that cross a letter already on the board, trying the ones that keep the board most compact first, and backs up when it gets stuck. If that finds nothing, it goes round again, this time also trying words that cross several letters at once, before it says there's no grid. It takes one step at a time and redraws the board between steps, starting slow so the search can be watched and speeding up as it goes; most hands are solved in well under a second.

## Built with

[Playset](https://bracketdash.github.io/playset/) draws the page: its stylesheet, the help window and the light / dark / system switch. Its utils plugin saves your tiles, and [AnnaGram](https://bracketdash.github.io/anna-gram/), a word library that plugs into Playset, reads the word list into the letter tree the solver walks. All of it loads from jsDelivr, so the folder is just the page, `app.js` (the page's code), `solver.js` (the search), `bananagrams.js` (the word list, packed by AnnaGram) and `styles.css`. Open `index.html` straight from disk, or see it live.

Tests: `npm install`, then `npm test`. `tests/solver.test.js` checks that every board the solver finishes follows the rules, that every hand of two or three tiles gets the right answer, and that it solves most real hands quickly.
