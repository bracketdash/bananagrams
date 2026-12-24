# Bananagrams Solver

Finds a grid that uses every one of your tiles, or plays a whole game by itself while you watch.

1. Go here: https://bracketdash.github.io/bananagrams/
2. To watch, tap **Deal a hand**, then **Auto**. It solves the hand, draws a tile, fits it in, and carries on until all 144 tiles are in one grid. When a tile just won't fit, it dumps a letter and takes three. The arrow at the top right makes it go faster, and tapping Auto again stops it.
3. To use it with a real game, type your tiles into **Your tiles**, such as `THESEWORDSAREFUN`, and tap **Solve**. Any tiles it can't place stay in a row above the board.
4. After a peel, add the new tile and tap **Solve** again, or leave **Auto** on and it solves each time you change your tiles. Your grid stays put if the tile fits, with the new tiles outlined. If it doesn't, it lifts off as few tiles as it can, and only starts over if that fails too. It works for a dump as well: take the letter out and add the three new ones. **Make a new grid instead** starts from scratch.
5. **Draw new tiles for me** draws the next tile from the bag after each solve. Dealing a hand turns it on. With Auto off, you tap Solve for each one.
6. Tap a word on the grid to see what it crosses, which letters make it longer, what else its letters spell, and a link to look it up. The game waits while you look. If your group won't count the word, tap **Don't use this word** and the grid is worked out again without it. The words you've ruled out are listed at the bottom of the page: tap one to use it again.

If no grid can use every tile, it says so: wait for the next peel, or dump a hard letter and try again. Your tiles, your grid and the words you've ruled out are saved in your browser.

## Words

Words come from the `bananagrams` list, about 10,700 everyday words packed into `bananagrams.js` in this folder. It leaves out rude words, and dictionary oddities such as QI and ZA, so if your group allows those, a hand it can't solve may still have a grid.

## How it works

The word list is read into a compact letter tree. The solver lays down a word made from the tiles, then adds words that cross a letter already on the board, trying the ones that keep the board most compact first, and backs up when it gets stuck. If that finds nothing, it goes round again, this time also trying words that cross several letters at once, before it says there's no grid. It takes one step at a time and redraws the board between steps, starting slow so the search can be watched and speeding up as it goes; most hands are solved in well under a second.

After a peel it doesn't start from an empty board. It gives the solver your grid as it stands, with only the new tiles in hand. If they won't fit, it tries lifting off each word that would leave a good grid behind, then each pair of words, starting with those that free the fewest tiles. With 30 tiles or more it then takes apart one corner of the grid at a time, bigger and bigger ones, since a big grid can nearly always be saved. Each try is kept short, and starts with the hardest of the loose letters, while there's still room for it: a Q left until last has nowhere to go, and it only takes apart places that have a U. Without this, most whole games got stuck on the last tile or two. With it, all 41 test games got every tile down.

## Built with

[Playset](https://bracketdash.github.io/playset/) draws the page: its stylesheet, the help window and the light / dark / system switch. Its utils plugin saves your tiles, the switch for how fast tiles move comes from [Hatchlings](https://github.com/bracketdash/hatchlings), and [AnnaGram](https://bracketdash.github.io/anna-gram/), a word library that plugs into Playset, reads the word list into the letter tree the solver walks. All of it loads from jsDelivr, so the folder is just the page, `app.js` (the page's code), `solver.js` (the search), `peel.js` (keeping your grid after a peel), `bananagrams.js` (the word list, packed by AnnaGram) and `styles.css`. Open `index.html` straight from disk, or see it live.

Tests: `npm install`, then `npm test`. `tests/solver.test.js` checks that every board the solver finishes follows the rules, that every hand of two or three tiles gets the right answer, and that it solves most real hands quickly. `tests/peel.test.js` plays whole hands a peel at a time, checking that every grid follows the rules and how much of it stays put, and plays one game to the last of the 144 tiles. `tests/page.test.js` checks that `index.html` asks for the newest copy of each file. Run `npm run stamp` after changing one, so nobody's browser mixes the new page with an old file it had saved.
