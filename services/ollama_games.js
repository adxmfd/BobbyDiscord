const fs = require('fs');
const path = require('path');
const { EmbedBuilder } = require('discord.js');

const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
const stateFile = path.join(dataDir, 'ollama_games.json');

let STATE = (() => {
  if (!fs.existsSync(stateFile)) return { games: {} };
  try {
    const j = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return { games: j.games || {} };
  } catch { return { games: {} }; }
})();

function save() {
  try { fs.writeFileSync(stateFile, JSON.stringify(STATE, null, 2), 'utf8'); } catch (e) {}
}

const HANGMAN_WORDS = [
  'APPLE','BANANA','GRAPE','ORANGE','CHERRY','PEACH','MANGO','LEMON',
  'BRIDGE','CASTLE','PALACE','TOWER','GARDEN','MEADOW','FOREST','RIVER',
  'COFFEE','BAGEL','PIZZA','PASTA','BURGER','TACO','SUSHI','DONUT',
  'DRAGON','PHOENIX','UNICORN','MERMAID','WIZARD','PIRATE','NINJA','SAMURAI',
  'GUITAR','PIANO','VIOLIN','DRUMS','TRUMPET','BANJO','FLUTE','CELLO',
  'PLANET','GALAXY','COMET','METEOR','NEBULA','ASTEROID','SATELLITE','ECLIPSE',
  'CAMERA','LAPTOP','PHONE','HEADSET','SPEAKER','MONITOR','KEYBOARD','MOUSE',
  'PUZZLE','MARBLE','KITE','BUBBLE','BALLOON','RAINBOW','LANTERN','CANDLE',
  'OCEAN','MOUNTAIN','DESERT','JUNGLE','VOLCANO','CANYON','GLACIER',
  'PENGUIN','OCTOPUS','ELEPHANT','GIRAFFE','PANDA','KOALA','TIGER','PEACOCK',
];

// Trivia bank: each item has a question and an array of acceptable answers (case-insensitive,
// punctuation-stripped via normalizeAnswer). Grouped by rough category in the comments for sanity;
// runtime picks at random from the whole pool.
const TRIVIA = [
  // ===== geography =====
  { q: "What's the largest planet in our solar system?", a: ['jupiter'] },
  { q: "What's the smallest planet in our solar system?", a: ['mercury'] },
  { q: "How many continents are there?", a: ['7', 'seven'] },
  { q: "What's the capital of France?", a: ['paris'] },
  { q: "What's the capital of Japan?", a: ['tokyo'] },
  { q: "What's the capital of Australia?", a: ['canberra'] },
  { q: "What's the capital of Canada?", a: ['ottawa'] },
  { q: "What's the capital of Brazil?", a: ['brasilia'] },
  { q: "What's the capital of Egypt?", a: ['cairo'] },
  { q: "What's the capital of Russia?", a: ['moscow'] },
  { q: "What's the capital of South Korea?", a: ['seoul'] },
  { q: "What's the capital of Argentina?", a: ['buenos aires'] },
  { q: "What's the capital of Mexico?", a: ['mexico city', 'cdmx'] },
  { q: "What's the capital of India?", a: ['new delhi', 'delhi'] },
  { q: "What's the capital of Germany?", a: ['berlin'] },
  { q: "What's the capital of Spain?", a: ['madrid'] },
  { q: "What's the capital of Italy?", a: ['rome'] },
  { q: "What's the capital of the Netherlands?", a: ['amsterdam'] },
  { q: "What's the capital of Norway?", a: ['oslo'] },
  { q: "What's the capital of Sweden?", a: ['stockholm'] },
  { q: "What's the capital of Greece?", a: ['athens'] },
  { q: "What's the capital of Thailand?", a: ['bangkok'] },
  { q: "What's the capital of Turkey?", a: ['ankara'] },
  { q: "What's the capital of Kenya?", a: ['nairobi'] },
  { q: "What's the capital of South Africa (executive)?", a: ['pretoria'] },
  { q: "What's the tallest mountain in the world?", a: ['mount everest', 'everest'] },
  { q: "What's the longest river in the world?", a: ['nile', 'nile river', 'amazon', 'amazon river'] },
  { q: "What's the largest ocean?", a: ['pacific', 'pacific ocean'] },
  { q: "What's the smallest ocean?", a: ['arctic', 'arctic ocean'] },
  { q: "What's the largest country by area?", a: ['russia'] },
  { q: "What's the smallest country in the world?", a: ['vatican city', 'vatican', 'vatican city state'] },
  { q: "What's the largest desert in the world?", a: ['antarctica', 'antarctic', 'sahara'] },
  { q: "Which country has the most population?", a: ['india', 'china'] },
  { q: "What sea is between Italy and Greece?", a: ['ionian sea', 'ionian', 'adriatic sea', 'adriatic'] },
  { q: "Which mountain range runs through South America?", a: ['andes', 'the andes'] },
  { q: "Which African country was formerly called Abyssinia?", a: ['ethiopia'] },
  { q: "Mount Fuji is in which country?", a: ['japan'] },
  { q: "Which river runs through London?", a: ['thames', 'river thames'] },
  { q: "Which strait separates Asia from North America?", a: ['bering strait', 'bering'] },
  { q: "What's the only continent without snakes?", a: ['antarctica'] },

  // ===== history =====
  { q: "What year did World War 2 end?", a: ['1945'] },
  { q: "What year did World War 1 start?", a: ['1914'] },
  { q: "Who was the first president of the United States?", a: ['george washington', 'washington'] },
  { q: "In what year did humans first land on the moon?", a: ['1969'] },
  { q: "Who was the first man on the moon?", a: ['neil armstrong', 'armstrong'] },
  { q: "What year did the Berlin Wall fall?", a: ['1989'] },
  { q: "Which ship sank on its maiden voyage in 1912?", a: ['titanic', 'the titanic', 'rms titanic'] },
  { q: "Who painted the Mona Lisa?", a: ['leonardo da vinci', 'da vinci', 'leonardo'] },
  { q: "Who painted the Sistine Chapel ceiling?", a: ['michelangelo'] },
  { q: "Who was the British PM during most of World War 2?", a: ['winston churchill', 'churchill'] },
  { q: "Which ancient wonder was located in Alexandria?", a: ['lighthouse', 'lighthouse of alexandria', 'pharos'] },
  { q: "Who discovered penicillin?", a: ['alexander fleming', 'fleming'] },
  { q: "What year did the Soviet Union dissolve?", a: ['1991'] },
  { q: "Who was the queen of England for 70 years until 2022?", a: ['elizabeth ii', 'queen elizabeth ii', 'elizabeth the second', 'queen elizabeth'] },
  { q: "Which civilization built Machu Picchu?", a: ['incas', 'inca', 'incan'] },
  { q: "What was the name of Hitler's autobiography?", a: ['mein kampf'] },
  { q: "Which country gifted the Statue of Liberty to the US?", a: ['france'] },
  { q: "Who wrote the Declaration of Independence (primary author)?", a: ['thomas jefferson', 'jefferson'] },
  { q: "Which empire was ruled by Genghis Khan?", a: ['mongol empire', 'mongol', 'mongolian empire'] },
  { q: "What year did the Titanic sink?", a: ['1912'] },

  // ===== science =====
  { q: "What's the chemical symbol for gold?", a: ['au'] },
  { q: "What's the chemical symbol for water?", a: ['h2o'] },
  { q: "What's the chemical symbol for silver?", a: ['ag'] },
  { q: "What's the chemical symbol for sodium?", a: ['na'] },
  { q: "What's the chemical symbol for iron?", a: ['fe'] },
  { q: "What's the chemical symbol for potassium?", a: ['k'] },
  { q: "What's the chemical symbol for oxygen?", a: ['o'] },
  { q: "What planet is known as the Red Planet?", a: ['mars'] },
  { q: "What planet has the most moons?", a: ['saturn', 'jupiter'] },
  { q: "What's the closest star to Earth?", a: ['sun', 'the sun'] },
  { q: "What's the closest star to the Sun (besides the Sun)?", a: ['proxima centauri', 'proxima'] },
  { q: "How many bones are in the adult human body?", a: ['206'] },
  { q: "What's the speed of light in km/s (rounded)?", a: ['300000', '299792', '299792458'] },
  { q: "What's the hardest natural substance on Earth?", a: ['diamond'] },
  { q: "What gas do plants absorb from the atmosphere?", a: ['carbon dioxide', 'co2'] },
  { q: "What gas do plants release into the atmosphere?", a: ['oxygen', 'o2'] },
  { q: "Who developed the theory of relativity?", a: ['einstein', 'albert einstein'] },
  { q: "What's the boiling point of water in Celsius?", a: ['100'] },
  { q: "What's the freezing point of water in Fahrenheit?", a: ['32'] },
  { q: "What's the powerhouse of the cell?", a: ['mitochondria', 'mitochondrion'] },
  { q: "What's the largest organ in the human body?", a: ['skin'] },
  { q: "How many chambers does the human heart have?", a: ['4', 'four'] },
  { q: "What's the most abundant gas in Earth's atmosphere?", a: ['nitrogen', 'n2'] },
  { q: "What force keeps planets in orbit around the sun?", a: ['gravity', 'gravitational force', 'gravitation'] },
  { q: "What's the unit of electrical resistance?", a: ['ohm', 'ohms'] },
  { q: "What's the rarest blood type?", a: ['ab negative', 'ab-'] },
  { q: "What's the universal blood donor type?", a: ['o negative', 'o-'] },
  { q: "What's the pH of pure water?", a: ['7', 'seven'] },
  { q: "What scientist proposed three laws of motion?", a: ['newton', 'isaac newton', 'sir isaac newton'] },
  { q: "What does DNA stand for?", a: ['deoxyribonucleic acid'] },
  { q: "What's the largest bone in the human body?", a: ['femur', 'thighbone'] },
  { q: "What's the smallest unit of matter?", a: ['atom'] },
  { q: "Which planet has rings most visibly?", a: ['saturn'] },
  { q: "What's the symbol for the chemical element mercury?", a: ['hg'] },
  { q: "What does H in pH stand for?", a: ['hydrogen'] },
  { q: "What's the only metal that's liquid at room temperature?", a: ['mercury'] },
  { q: "How many planets are in our solar system?", a: ['8', 'eight'] },

  // ===== math =====
  { q: "How many sides does a hexagon have?", a: ['6', 'six'] },
  { q: "How many sides does an octagon have?", a: ['8', 'eight'] },
  { q: "How many sides does a pentagon have?", a: ['5', 'five'] },
  { q: "How many sides does a stop sign have?", a: ['8', 'eight'] },
  { q: "How many minutes in a full day?", a: ['1440'] },
  { q: "How many seconds in an hour?", a: ['3600'] },
  { q: "What's the square root of 144?", a: ['12', 'twelve'] },
  { q: "What's the square root of 169?", a: ['13', 'thirteen'] },
  { q: "What's pi to 2 decimal places?", a: ['3.14', '314'] },
  { q: "What's 7 times 8?", a: ['56'] },
  { q: "What's 12 times 12?", a: ['144'] },
  { q: "How many degrees in a triangle's interior angles total?", a: ['180'] },
  { q: "How many degrees in a circle?", a: ['360'] },
  { q: "What's the smallest prime number?", a: ['2', 'two'] },
  { q: "What's 2 to the power of 10?", a: ['1024'] },
  { q: "What's the only even prime number?", a: ['2', 'two'] },
  { q: "How many zeros in one million?", a: ['6', 'six'] },
  { q: "How many zeros in one billion (short scale)?", a: ['9', 'nine'] },
  { q: "What number is represented by the Roman numeral XL?", a: ['40', 'forty'] },
  { q: "What number is represented by the Roman numeral C?", a: ['100', 'one hundred'] },

  // ===== sports =====
  { q: "How many players are on a soccer team on the field?", a: ['11', 'eleven'] },
  { q: "How many players are on a basketball team on the court?", a: ['5', 'five'] },
  { q: "How many holes in a standard round of golf?", a: ['18', 'eighteen'] },
  { q: "How long is a marathon in miles (rounded)?", a: ['26', '262', '26.2'] },
  { q: "How many rings are in the Olympic logo?", a: ['5', 'five'] },
  { q: "In what country were the Olympics founded?", a: ['greece'] },
  { q: "How often are the Summer Olympics held?", a: ['4 years', 'every 4 years', 'four years', 'every four years'] },
  { q: "What sport is known as 'the beautiful game'?", a: ['soccer', 'football'] },
  { q: "How many points is a touchdown worth in NFL football?", a: ['6', 'six'] },
  { q: "What sport uses the term 'love' for zero?", a: ['tennis'] },
  { q: "Which country has won the most FIFA World Cups?", a: ['brazil'] },
  { q: "In what sport would you find a pommel horse?", a: ['gymnastics'] },
  { q: "How many strings does a standard guitar have?", a: ['6', 'six'] },
  { q: "What's the maximum break in snooker?", a: ['147'] },
  { q: "How many players are on an ice hockey team on the ice (per side, incl. goalie)?", a: ['6', 'six'] },
  { q: "Which boxer was known as 'The Greatest'?", a: ['muhammad ali', 'ali', 'cassius clay'] },
  { q: "How many minutes in a full NBA basketball game (regulation)?", a: ['48', 'forty eight', 'forty-eight'] },
  { q: "How many points is a 3-pointer in basketball?", a: ['3', 'three'] },
  { q: "Where were the 2020 Summer Olympics held?", a: ['tokyo', 'tokyo japan'] },
  { q: "How many quarters in an NFL football game?", a: ['4', 'four'] },

  // ===== pop culture / movies / tv =====
  { q: "Who directed Jurassic Park (1993)?", a: ['steven spielberg', 'spielberg'] },
  { q: "Which actor played Iron Man in the MCU?", a: ['robert downey jr', 'rdj', 'robert downey', 'robert downey junior'] },
  { q: "What's the highest-grossing film of all time (as of recent years)?", a: ['avatar'] },
  { q: "What's the name of the wizarding school in Harry Potter?", a: ['hogwarts'] },
  { q: "What's the One Ring inscription's language?", a: ['black speech', 'mordor'] },
  { q: "Who played Jack in the movie Titanic?", a: ['leonardo dicaprio', 'leo dicaprio', 'dicaprio', 'leonardo'] },
  { q: "What animated film features the song 'Let It Go'?", a: ['frozen'] },
  { q: "What's the name of the toy cowboy in Toy Story?", a: ['woody'] },
  { q: "Who created the comic character Spider-Man?", a: ['stan lee', 'lee'] },
  { q: "Which streaming service made Stranger Things?", a: ['netflix'] },
  { q: "What's the name of Harry Potter's owl?", a: ['hedwig'] },
  { q: "Who voiced Shrek?", a: ['mike myers', 'myers'] },
  { q: "Which sitcom features a coffee shop called Central Perk?", a: ['friends'] },
  { q: "What's the name of the kingdom in Frozen?", a: ['arendelle'] },
  { q: "Who played the Joker in The Dark Knight (2008)?", a: ['heath ledger', 'ledger'] },
  { q: "In what year was the first iPhone released?", a: ['2007'] },
  { q: "Who founded Microsoft alongside Paul Allen?", a: ['bill gates', 'gates', 'william gates'] },
  { q: "Who is the CEO of Tesla?", a: ['elon musk', 'musk'] },
  { q: "What's the most subscribed YouTube channel (as of recent years)?", a: ['mrbeast', 't series', 'tseries'] },

  // ===== music =====
  { q: "How many members were in The Beatles?", a: ['4', 'four'] },
  { q: "Who sings 'Bohemian Rhapsody'?", a: ['queen'] },
  { q: "What's the best-selling album of all time?", a: ['thriller', 'thriller by michael jackson'] },
  { q: "Who is known as the King of Pop?", a: ['michael jackson', 'mj', 'jackson'] },
  { q: "Who wrote the song 'Imagine'?", a: ['john lennon', 'lennon'] },
  { q: "How many keys are on a standard piano?", a: ['88', 'eighty eight', 'eighty-eight'] },
  { q: "What instrument has 88 keys?", a: ['piano'] },
  { q: "Which rapper made the album 'good kid, m.A.A.d city'?", a: ['kendrick lamar', 'kendrick'] },
  { q: "Who is known as the Queen of Pop?", a: ['madonna'] },
  { q: "What band did Freddie Mercury front?", a: ['queen'] },
  { q: "Who composed 'The Four Seasons'?", a: ['vivaldi', 'antonio vivaldi'] },
  { q: "Who composed the 9th Symphony with 'Ode to Joy'?", a: ['beethoven', 'ludwig van beethoven', 'ludwig beethoven'] },

  // ===== literature =====
  { q: "Who wrote Romeo and Juliet?", a: ['shakespeare', 'william shakespeare'] },
  { q: "Who wrote 1984?", a: ['george orwell', 'orwell'] },
  { q: "Who wrote The Great Gatsby?", a: ['f scott fitzgerald', 'fitzgerald', 'fscott fitzgerald', 'francis scott fitzgerald'] },
  { q: "Who wrote Pride and Prejudice?", a: ['jane austen', 'austen'] },
  { q: "Who wrote The Lord of the Rings?", a: ['jrr tolkien', 'tolkien', 'jr r tolkien', 'jrr tolkein'] },
  { q: "Who wrote the Harry Potter series?", a: ['jk rowling', 'rowling', 'j k rowling', 'joanne rowling'] },
  { q: "Who wrote Hamlet?", a: ['shakespeare', 'william shakespeare'] },
  { q: "Which author created Sherlock Holmes?", a: ['arthur conan doyle', 'conan doyle', 'doyle', 'sir arthur conan doyle'] },
  { q: "Who wrote The Catcher in the Rye?", a: ['jd salinger', 'salinger', 'j d salinger'] },
  { q: "What novel begins with 'Call me Ishmael'?", a: ['moby dick', 'moby-dick'] },
  { q: "Who wrote 'The Old Man and the Sea'?", a: ['hemingway', 'ernest hemingway'] },
  { q: "Which Stephen King novel features the character Jack Torrance?", a: ['the shining', 'shining'] },

  // ===== animals / nature =====
  { q: "What's the largest mammal?", a: ['blue whale', 'whale'] },
  { q: "What's the fastest land animal?", a: ['cheetah'] },
  { q: "What's the tallest animal in the world?", a: ['giraffe'] },
  { q: "How many legs does a spider have?", a: ['8', 'eight'] },
  { q: "How many legs does an insect have?", a: ['6', 'six'] },
  { q: "How many hearts does an octopus have?", a: ['3', 'three'] },
  { q: "What's a group of lions called?", a: ['pride', 'a pride'] },
  { q: "What's a group of crows called?", a: ['murder', 'a murder'] },
  { q: "What's a group of wolves called?", a: ['pack', 'a pack'] },
  { q: "What's the largest species of bear?", a: ['polar bear', 'polar'] },
  { q: "Which bird is the symbol of the United States?", a: ['bald eagle', 'eagle', 'american bald eagle'] },
  { q: "Which animal is the national symbol of China?", a: ['panda', 'giant panda'] },
  { q: "What's the only mammal that can fly?", a: ['bat', 'bats'] },
  { q: "What color is a polar bear's skin under its fur?", a: ['black'] },
  { q: "How long is an elephant's pregnancy (months, rounded)?", a: ['22', '21'] },
  { q: "What's the smallest bird in the world?", a: ['bee hummingbird', 'hummingbird'] },
  { q: "Which animal has the longest lifespan?", a: ['greenland shark', 'tortoise', 'jellyfish', 'immortal jellyfish'] },
  { q: "What's a baby kangaroo called?", a: ['joey'] },
  { q: "What's a baby goat called?", a: ['kid'] },
  { q: "Which sea creature has tentacles and ink?", a: ['octopus', 'squid'] },

  // ===== food =====
  { q: "What country is sushi originally from?", a: ['japan'] },
  { q: "What country is pasta most associated with?", a: ['italy'] },
  { q: "What's the main ingredient in guacamole?", a: ['avocado'] },
  { q: "What's the main ingredient in hummus?", a: ['chickpeas', 'chickpea', 'garbanzo beans', 'garbanzo'] },
  { q: "What spice gives curry its yellow color?", a: ['turmeric'] },
  { q: "What fruit is known as 'the king of fruits' in Southeast Asia?", a: ['durian'] },
  { q: "What's the most expensive spice by weight?", a: ['saffron'] },
  { q: "What animal does veal come from?", a: ['calf', 'cow', 'young cow'] },
  { q: "What country invented pizza?", a: ['italy'] },
  { q: "What's the main ingredient in tofu?", a: ['soybeans', 'soy', 'soybean'] },
  { q: "What ingredient makes bread rise?", a: ['yeast'] },
  { q: "What's the national dish of Japan?", a: ['sushi', 'ramen'] },
  { q: "Which country produces the most coffee?", a: ['brazil'] },
  { q: "What's the main ingredient in chocolate?", a: ['cocoa', 'cacao', 'cocoa beans'] },

  // ===== mythology / religion =====
  { q: "Who is the Greek god of the sea?", a: ['poseidon'] },
  { q: "Who is the Greek god of thunder?", a: ['zeus'] },
  { q: "Who is the Norse god of thunder?", a: ['thor'] },
  { q: "Who is the Egyptian god of the dead?", a: ['anubis', 'osiris'] },
  { q: "What's the name of Thor's hammer?", a: ['mjolnir'] },
  { q: "Who is the Greek goddess of love?", a: ['aphrodite'] },
  { q: "Who is the Greek god of war?", a: ['ares'] },
  { q: "Who is the Roman equivalent of Zeus?", a: ['jupiter'] },
  { q: "What's the name of the rainbow bridge in Norse mythology?", a: ['bifrost', 'bifrost bridge'] },

  // ===== video games =====
  { q: "What's the best-selling video game of all time?", a: ['minecraft'] },
  { q: "Who's the main character of The Legend of Zelda?", a: ['link'] },
  { q: "Who's the protagonist of Super Mario games?", a: ['mario'] },
  { q: "What's the name of Sonic the Hedgehog's nemesis?", a: ['dr eggman', 'eggman', 'dr robotnik', 'robotnik'] },
  { q: "In Pokémon, what type is Pikachu?", a: ['electric'] },
  { q: "What yellow Pokémon is the franchise mascot?", a: ['pikachu'] },
  { q: "What's the main resource in Minecraft used as currency by villagers?", a: ['emeralds', 'emerald'] },
  { q: "Which company makes the PlayStation?", a: ['sony'] },
  { q: "Which company makes the Xbox?", a: ['microsoft'] },
  { q: "What's the highest rank in chess?", a: ['grandmaster', 'gm'] },
  { q: "What game ends with checkmate?", a: ['chess'] },

  // ===== currency / language =====
  { q: "What's the currency of Japan?", a: ['yen', 'japanese yen'] },
  { q: "What's the currency of the UK?", a: ['pound', 'pound sterling', 'british pound', 'gbp'] },
  { q: "What's the currency of the European Union (most countries)?", a: ['euro'] },
  { q: "What's the currency of India?", a: ['rupee', 'indian rupee'] },
  { q: "What's the most spoken language in the world?", a: ['mandarin', 'chinese', 'english'] },
  { q: "What's the official language of Brazil?", a: ['portuguese'] },
  { q: "What's the official language of Egypt?", a: ['arabic'] },
  { q: "What's the most widely used alphabet in the world?", a: ['latin', 'latin alphabet', 'roman', 'roman alphabet'] },

  // ===== random general =====
  { q: "How many colors are in a rainbow?", a: ['7', 'seven'] },
  { q: "What color do you get mixing blue and yellow?", a: ['green'] },
  { q: "What color do you get mixing red and blue?", a: ['purple', 'violet'] },
  { q: "How many days are in a leap year?", a: ['366'] },
  { q: "How many cards are in a standard deck (no jokers)?", a: ['52', 'fifty two', 'fifty-two'] },
  { q: "How many time zones does Russia span?", a: ['11', 'eleven'] },
  { q: "What does WWW stand for?", a: ['world wide web'] },
  { q: "What does URL stand for?", a: ['uniform resource locator'] },
  { q: "What does CPU stand for?", a: ['central processing unit'] },
  { q: "What does HTTP stand for?", a: ['hypertext transfer protocol'] },
  { q: "How many wonders of the ancient world were there?", a: ['7', 'seven'] },
  { q: "What's the largest lake in the world by surface area?", a: ['caspian sea', 'caspian'] },
  { q: "Which color is at the top of a rainbow?", a: ['red'] },
  { q: "What's the unit of time defined as 1/60 of a minute?", a: ['second'] },
  { q: "What's the loudest animal on Earth?", a: ['blue whale', 'sperm whale'] },
  { q: "What's the only letter not in any US state name?", a: ['q'] },
  { q: "What's the rarest m&m color?", a: ['brown', 'tan'] },
  { q: "What planet is closest to the sun?", a: ['mercury'] },
  { q: "How many sides does a dodecagon have?", a: ['12', 'twelve'] },
  { q: "What's the only food that never spoils?", a: ['honey'] },
  { q: "What's the longest-running animated TV series in the US?", a: ['the simpsons', 'simpsons'] },
];

function normalizeAnswer(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '').trim();
}

function pickQuestion(exclude = []) {
  const pool = TRIVIA.filter((_, i) => !exclude.includes(i));
  const arr = pool.length ? pool : TRIVIA;
  const i = Math.floor(Math.random() * arr.length);
  // map back to original index
  return TRIVIA.indexOf(arr[i]);
}

function getGame(channelId, askerId) {
  const g = STATE.games[channelId];
  if (!g) return null;
  // Group games belong to the channel as a whole — any participant (or anyone in the channel for
  // free-for-all modes) can interact with them, not just the original starter.
  if (g.multiplayer) return g;
  if (g.askerId === askerId) return g;
  return null;
}

const START_PATTERNS = [
  { type: 'hangman',       re: /\b(?:play|start|do|wanna|lets?|how\s*about)\s+(?:a\s+game\s+of\s+)?hangman\b/i },
  { type: 'tictactoe',     re: /\b(?:play|start|lets?|wanna|how\s*about)\s+(?:a\s+game\s+of\s+)?(?:tic[\s-]*tac[\s-]*toe|ttt)\b/i },
  { type: 'rps',           re: /\b(?:play|start|lets?|wanna|how\s*about)\s+(?:a\s+game\s+of\s+)?(?:rock[\s-]*paper[\s-]*scissors|rps)\b/i },
  { type: 'trivia',        re: /\b(?:play|start|lets?|wanna|how\s*about|do)\s+(?:some\s+|a\s+game\s+of\s+|a\s+round\s+of\s+)?trivia\b/i },
  { type: 'wordle',        re: /\b(?:play|start|lets?|wanna|how\s*about|do)\s+(?:a\s+game\s+of\s+)?wordle\b/i },
  { type: 'connect4',      re: /\b(?:play|start|lets?|wanna|how\s*about)\s+(?:a\s+game\s+of\s+)?(?:connect[\s-]*4|connect[\s-]*four|c4)\b/i },
  { type: 'higherlower',   re: /\b(?:play|start|lets?|wanna|how\s*about)\s+(?:a\s+game\s+of\s+)?(?:higher[\s-]*or[\s-]*lower|higher[\s-]*lower|hi[\s-]*lo)\b/i },
  { type: 'group_hangman', re: /\b(?:play|start|lets?|wanna|how\s*about)\s+(?:a\s+round\s+of\s+|a\s+game\s+of\s+)?group\s+hangman\b/i },
  { type: 'categories',    re: /\b(?:play|start|lets?|wanna|how\s*about)\s+(?:a\s+game\s+of\s+|a\s+round\s+of\s+)?categor(?:y|ies)(?:\s+race)?\b/i },
  { type: 'panel_judge',   re: /\b(?:play|start|lets?|wanna|how\s*about|do)\s+(?:a\s+round\s+of\s+|a\s+game\s+of\s+|bobby'?s?\s+)?(?:panel\s+judge|hot\s+takes?|judge\s+panel)\b/i },
  { type: 'mafia',         re: /\b(?:play|start|lets?|wanna|how\s*about)\s+(?:a\s+game\s+of\s+|a\s+round\s+of\s+)?mafia\b/i },
];
const STOP_RE = /\b(?:stop|quit|end\s+game|cancel|nevermind|never\s*mind|exit\s+game|im?\s+done|done\s+playing)\b/i;

// "what games do you have / play / know", "list games", "games list", "show me your games", etc.
// Also covers third-person ("what games does bobby have"), "any games", and "all his games" phrasings
// so users talking ABOUT bobby in his channel still get the canonical embed.
// Deterministic handler — bypasses the LLM so the list is always accurate and complete.
const LIST_GAMES_RE = /\b(?:what\s+games|which\s+games|list\s+games|games\s+list|show\s+(?:me\s+)?(?:your\s+|all\s+|his\s+|bobby'?s\s+)?games|what\s+can\s+(?:you|u|we|i)\s+play|what\s+(?:do|does)\s+(?:you|u|he|she|they|bobby)\s+(?:play|have|know|got)|games\s+(?:do|does)\s+(?:you|u|he|she|they|bobby)\s+(?:have|play|know|got)|what\s+games?\s+(?:do\s+|does\s+)?(?:you|u|he|she|they|bobby)\s+(?:have|got|know|play)|any\s+games\s+(?:you|u|he|she|they|bobby)\s+(?:have|play|know|got)|(?:do|does)\s+(?:you|u|he|she|they|bobby)\s+(?:have|know|got)\s+any\s+games|all\s+(?:your\s+|his\s+|bobby'?s\s+)?games)\b/i;

const SINGLEPLAYER_GAMES = [
  { name: 'Hangman',            trigger: '`play hangman`',           desc: 'classic — guess letters one at a time, 6 wrong = lose' },
  { name: 'Tic Tac Toe',        trigger: '`play tic tac toe`',        desc: 'you vs bobby, pick a spot 1-9' },
  { name: 'Rock Paper Scissors',trigger: '`play rps`',                desc: 'first to win is the win, type rock/paper/scissors' },
  { name: 'Trivia',             trigger: '`play trivia`',             desc: 'general knowledge questions, type your answer in chat' },
  { name: 'Wordle',             trigger: '`play wordle`',             desc: '5-letter word, 6 guesses, 🟩🟨⬜ tile feedback' },
];
const MULTIPLAYER_GAMES = [
  { name: 'Connect 4',           trigger: '`play connect 4` (optionally @ someone)', desc: '1v1 — first to four in a row, type column 1-7' },
  { name: 'Higher or Lower',     trigger: '`play higher or lower`',                  desc: 'bobby picks 1-100, anyone guesses, range narrows' },
  { name: 'Group Hangman',       trigger: '`play group hangman`',                    desc: 'everyone can guess — single-letter messages only, free chat otherwise. per-player scoring' },
  { name: 'Categories Race',     trigger: '`play categories`',                       desc: 'name a `<category>` starting with `<letter>` — first 5 unique correct = 1 point each' },
  { name: "Bobby's Panel Judge", trigger: '`play panel judge`',                      desc: 'hot take prompt → everyone submits → starter types `judge` → bobby picks winner + roasts worst' },
  { name: 'Mafia',               trigger: '`play mafia`',                            desc: 'sign-up → bobby DMs roles → night kills + day votes until mafia is out or outnumbers villagers (4-12 players)' },
];

function listGamesEmbed() {
  const fmt = (arr) => arr.map(g => `**${g.name}** — ${g.trigger}\n${g.desc}`).join('\n\n');
  return new EmbedBuilder()
    .setTitle("bobby's games")
    .setDescription("here's everything i can run. type the trigger in any channel where i can see you (or in my channel) to start. say `stop` to end a game.")
    .addFields(
      { name: `🎮 singleplayer (${SINGLEPLAYER_GAMES.length})`,        value: fmt(SINGLEPLAYER_GAMES) },
      { name: `👥 multiplayer / group (${MULTIPLAYER_GAMES.length})`,  value: fmt(MULTIPLAYER_GAMES) },
    )
    .setColor(0x3AA2FF)
    .setFooter({ text: `${SINGLEPLAYER_GAMES.length + MULTIPLAYER_GAMES.length} games total` });
}

function detectStartIntent(content) {
  for (const p of START_PATTERNS) if (p.re.test(content)) return p.type;
  return null;
}

// ===== HANGMAN =====

function startHangman(channelId, askerId) {
  const word = HANGMAN_WORDS[Math.floor(Math.random() * HANGMAN_WORDS.length)];
  STATE.games[channelId] = {
    type: 'hangman', askerId, word,
    correct: [], wrong: [], misses: 0,
    channelId, startedAt: Date.now(),
  };
  save();
  return STATE.games[channelId];
}

function hangmanDisplay(game) {
  return game.word.split('').map(c => game.correct.includes(c) ? c : '-').join(' ');
}

function hangmanEmbed(game, statusLine) {
  const desc = [
    statusLine || '',
    '```',
    `word:    ${hangmanDisplay(game)}`,
    `correct: ${game.correct.join(' ') || '(none)'}`,
    `wrong:   ${game.wrong.join(' ') || '(none)'}`,
    `misses:  ${game.misses}/6`,
    '```',
  ].filter(Boolean).join('\n');
  return new EmbedBuilder()
    .setTitle('Hangman')
    .setDescription(desc)
    .setColor(game.misses >= 5 ? 0xED4245 : game.misses >= 3 ? 0xFAA61A : 0x3AA2FF)
    .setFooter({ text: 'guess one letter at a time, type "stop" to quit' });
}

function processHangman(game, input) {
  const t = String(input).trim();
  const m = t.match(/^([a-zA-Z])$/);
  if (!m) return { embeds: [hangmanEmbed(game, 'one letter at a time bro')] };
  const letter = m[1].toUpperCase();
  if (game.correct.includes(letter) || game.wrong.includes(letter)) {
    return { embeds: [hangmanEmbed(game, `already guessed ${letter}, try another`)] };
  }
  if (game.word.includes(letter)) {
    game.correct.push(letter);
    const won = game.word.split('').every(c => game.correct.includes(c));
    save();
    if (won) {
      const finalEmbed = hangmanEmbed(game, `yoo you got it, word was **${game.word}**`);
      delete STATE.games[game.channelId]; save();
      return { embeds: [finalEmbed], content: 'type "play hangman" to go again', ended: true };
    }
    return { embeds: [hangmanEmbed(game, `${letter} is in there, nice`)] };
  } else {
    game.wrong.push(letter);
    game.misses++;
    save();
    if (game.misses >= 6) {
      const finalEmbed = hangmanEmbed(game, `nope, no ${letter}, you ran out, word was **${game.word}**`);
      delete STATE.games[game.channelId]; save();
      return { embeds: [finalEmbed], ended: true };
    }
    return { embeds: [hangmanEmbed(game, `nope, no ${letter}`)] };
  }
}

// ===== TIC-TAC-TOE =====

function startTicTacToe(channelId, askerId) {
  STATE.games[channelId] = {
    type: 'tictactoe', askerId,
    board: [' ',' ',' ',' ',' ',' ',' ',' ',' '],
    userMark: 'X', botMark: 'O',
    channelId, startedAt: Date.now(),
  };
  save();
  return STATE.games[channelId];
}

function tttBoardStr(game) {
  const c = game.board.map((v, i) => v === ' ' ? String(i + 1) : v);
  return [
    '```',
    ` ${c[0]} | ${c[1]} | ${c[2]} `,
    '-----------',
    ` ${c[3]} | ${c[4]} | ${c[5]} `,
    '-----------',
    ` ${c[6]} | ${c[7]} | ${c[8]} `,
    '```',
  ].join('\n');
}

function tttEmbed(game, statusLine, color = 0x3AA2FF) {
  const desc = [statusLine || '', tttBoardStr(game)].filter(Boolean).join('\n');
  return new EmbedBuilder()
    .setTitle('Tic Tac Toe')
    .setDescription(desc)
    .setColor(color)
    .setFooter({ text: 'pick a number 1-9, type "stop" to quit' });
}

const TTT_LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
function tttWin(board, mark) { return TTT_LINES.some(l => l.every(i => board[i] === mark)); }
function tttFull(board) { return board.every(c => c !== ' '); }

function tttBotMove(board, botMark, userMark) {
  const empty = board.map((v, i) => v === ' ' ? i : -1).filter(i => i >= 0);
  for (const i of empty) { const t = board.slice(); t[i] = botMark; if (tttWin(t, botMark)) return i; }
  for (const i of empty) { const t = board.slice(); t[i] = userMark; if (tttWin(t, userMark)) return i; }
  if (board[4] === ' ') return 4;
  const corners = [0,2,6,8].filter(i => board[i] === ' ');
  if (corners.length) return corners[Math.floor(Math.random() * corners.length)];
  return empty[Math.floor(Math.random() * empty.length)];
}

function processTicTacToe(game, input) {
  const m = String(input).trim().match(/^([1-9])$/);
  if (!m) return { embeds: [tttEmbed(game, 'pick a number 1-9')] };
  const pos = Number(m[1]) - 1;
  if (game.board[pos] !== ' ') return { embeds: [tttEmbed(game, 'that spot is taken')] };
  game.board[pos] = game.userMark;
  if (tttWin(game.board, game.userMark)) {
    save(); const e = tttEmbed(game, 'you won, ggs', 0x57F287);
    delete STATE.games[game.channelId]; save();
    return { embeds: [e], ended: true };
  }
  if (tttFull(game.board)) {
    save(); const e = tttEmbed(game, 'draw, no spots left', 0xFAA61A);
    delete STATE.games[game.channelId]; save();
    return { embeds: [e], ended: true };
  }
  const botPos = tttBotMove(game.board, game.botMark, game.userMark);
  game.board[botPos] = game.botMark;
  if (tttWin(game.board, game.botMark)) {
    save(); const e = tttEmbed(game, `i put O at ${botPos + 1}, i win`, 0xED4245);
    delete STATE.games[game.channelId]; save();
    return { embeds: [e], ended: true };
  }
  if (tttFull(game.board)) {
    save(); const e = tttEmbed(game, `i put O at ${botPos + 1}, draw`, 0xFAA61A);
    delete STATE.games[game.channelId]; save();
    return { embeds: [e], ended: true };
  }
  save();
  return { embeds: [tttEmbed(game, `i put O at ${botPos + 1}, your turn`)] };
}

// ===== ROCK PAPER SCISSORS =====

function startRps(channelId, askerId) {
  STATE.games[channelId] = {
    type: 'rps', askerId,
    score: { user: 0, bot: 0, ties: 0 },
    channelId, startedAt: Date.now(),
  };
  save();
  return STATE.games[channelId];
}

function processRps(game, input) {
  const t = String(input).trim().toLowerCase();
  let user = null;
  if (/^(rock|r|🪨)$/.test(t)) user = 'rock';
  else if (/^(paper|p|📄)$/.test(t)) user = 'paper';
  else if (/^(scissors|s|✂️|✂)$/.test(t)) user = 'scissors';
  if (!user) return { content: `pick rock, paper, or scissors\nscore: you ${game.score.user}, me ${game.score.bot}, ties ${game.score.ties}` };
  const choices = ['rock', 'paper', 'scissors'];
  const bot = choices[Math.floor(Math.random() * 3)];
  let line;
  if (user === bot) { game.score.ties++; line = `we both picked ${user}, tie`; }
  else if ((user === 'rock' && bot === 'scissors') || (user === 'paper' && bot === 'rock') || (user === 'scissors' && bot === 'paper')) {
    game.score.user++; line = `you ${user}, me ${bot}, you win`;
  } else {
    game.score.bot++; line = `you ${user}, me ${bot}, i win`;
  }
  save();
  return { content: `${line}\nscore: you ${game.score.user}, me ${game.score.bot}, ties ${game.score.ties}\n\ntype rock, paper, or scissors to go again, or "stop" to end` };
}

// ===== TRIVIA =====

function startTrivia(channelId, askerId) {
  const qIdx = pickQuestion([]);
  STATE.games[channelId] = {
    type: 'trivia', askerId,
    score: { correct: 0, wrong: 0 },
    asked: [qIdx],
    currentQ: qIdx,
    channelId, startedAt: Date.now(),
  };
  save();
  return STATE.games[channelId];
}

function triviaEmbed(game, statusLine, color = 0x3AA2FF) {
  const q = TRIVIA[game.currentQ];
  const desc = [
    statusLine || '',
    `**${q.q}**`,
    '',
    `score: ${game.score.correct} correct, ${game.score.wrong} wrong`,
  ].filter(Boolean).join('\n');
  return new EmbedBuilder()
    .setTitle('Trivia')
    .setDescription(desc)
    .setColor(color)
    .setFooter({ text: 'type your answer, or "stop" to end' });
}

function processTrivia(game, input) {
  const q = TRIVIA[game.currentQ];
  const userAns = normalizeAnswer(input);
  if (!userAns) return { embeds: [triviaEmbed(game, 'type an actual answer bro')] };
  const correct = q.a.some(acc => normalizeAnswer(acc) === userAns);
  if (correct) {
    game.score.correct++;
  } else {
    game.score.wrong++;
  }
  // pick next question (avoid recent)
  const nextIdx = pickQuestion(game.asked.slice(-10));
  game.asked.push(nextIdx);
  game.currentQ = nextIdx;
  save();
  const statusLine = correct
    ? `correct, the answer was ${q.a[0]}`
    : `incorrect, the answer was ${q.a[0]}`;
  return { embeds: [triviaEmbed(game, statusLine, correct ? 0x57F287 : 0xED4245)] };
}

// ===== UNIFIED ENTRY =====

// ===== WORDLE =====
// 5-letter daily-Wordle clone, 6 attempts, colored emoji feedback for each guess.
// Word list comes from the an-array-of-english-words npm package — ~275k English words
// filtered to 5-letter alphabetic words → ~12.6k valid Wordle words. Used for both the
// answer pool (Bobby picks from here) and guess validation (player guesses must be in this list).
const _ENGLISH_WORDS = require('an-array-of-english-words');
const WORDLE_WORDS = _ENGLISH_WORDS
  .filter(w => w.length === 5 && /^[a-z]+$/.test(w))
  .map(w => w.toUpperCase());
console.log(`[wordle] loaded ${WORDLE_WORDS.length} 5-letter english words`);

function startWordle(channelId, askerId) {
  const word = WORDLE_WORDS[Math.floor(Math.random() * WORDLE_WORDS.length)];
  STATE.games[channelId] = {
    type: 'wordle', askerId, word,
    guesses: [], // [{ word: 'CRANE', tiles: '🟩🟨⬜⬜🟨' }]
    used: { green: [], yellow: [], gray: [] },
    channelId, startedAt: Date.now(),
  };
  save();
  return STATE.games[channelId];
}

function wordleTiles(guess, target) {
  // standard wordle coloring: green = right letter right slot, yellow = wrong slot, gray = not in word
  // handle duplicates: a letter can only "consume" each target occurrence once.
  const g = guess.split(''), t = target.split('');
  const out = Array(5).fill('⬜');
  const counts = {};
  for (const c of t) counts[c] = (counts[c] || 0) + 1;
  // first pass: greens
  for (let i = 0; i < 5; i++) {
    if (g[i] === t[i]) { out[i] = '🟩'; counts[g[i]]--; }
  }
  // second pass: yellows (only if there's still an unmatched occurrence)
  for (let i = 0; i < 5; i++) {
    if (out[i] === '🟩') continue;
    if (counts[g[i]] > 0) { out[i] = '🟨'; counts[g[i]]--; }
  }
  return out.join('');
}

function wordleEmbed(game, statusLine, color = 0x3AA2FF) {
  const rows = game.guesses.map(g => `${g.tiles}  \`${g.word}\``).join('\n') || '(no guesses yet)';
  const kb = (game.used.green.length ? `🟩 ${game.used.green.join(' ')}\n` : '')
           + (game.used.yellow.length ? `🟨 ${game.used.yellow.join(' ')}\n` : '')
           + (game.used.gray.length ? `⬜ ${game.used.gray.join(' ')}` : '');
  return new EmbedBuilder()
    .setTitle(`Wordle — attempt ${game.guesses.length}/6`)
    .setDescription([statusLine || '', '', rows, '', kb].filter(s => s !== undefined).join('\n'))
    .setColor(color)
    .setFooter({ text: 'guess any 5-letter word, type "stop" to quit' });
}

function processWordle(game, input) {
  const t = String(input).trim().toUpperCase();
  if (!/^[A-Z]{5}$/.test(t)) {
    return null; // ignore non-5-letter input (lets normal chat flow if it's a question, etc.)
  }
  if (!WORDLE_WORDS.includes(t)) {
    return { embeds: [wordleEmbed(game, `${t} isnt in the word list, pick another`)] };
  }
  const tiles = wordleTiles(t, game.word);
  game.guesses.push({ word: t, tiles });
  // update keyboard tracker
  for (let i = 0; i < 5; i++) {
    const ch = t[i];
    if (tiles[i] === '🟩' && !game.used.green.includes(ch)) game.used.green.push(ch);
    else if (tiles[i] === '🟨' && !game.used.green.includes(ch) && !game.used.yellow.includes(ch)) game.used.yellow.push(ch);
    else if (tiles[i] === '⬜' && !game.used.green.includes(ch) && !game.used.yellow.includes(ch) && !game.used.gray.includes(ch)) game.used.gray.push(ch);
  }
  save();
  if (t === game.word) {
    const final = wordleEmbed(game, `nailed it in ${game.guesses.length}, word was **${game.word}**`, 0x57F287);
    delete STATE.games[game.channelId]; save();
    return { embeds: [final], ended: true };
  }
  if (game.guesses.length >= 6) {
    const final = wordleEmbed(game, `ran out, word was **${game.word}**`, 0xED4245);
    delete STATE.games[game.channelId]; save();
    return { embeds: [final], ended: true };
  }
  return { embeds: [wordleEmbed(game, '')] };
}

// ===== CONNECT 4 =====
// 7 wide x 6 tall. PvP only — start with a challenge ("@user wanna play connect 4"); first person
// to react/reply "in" or "join" becomes player 2. Falls back to vs Bobby (random move) after 60s.

const C4_COLS = 7, C4_ROWS = 6;
const C4_EMPTY = '⚫', C4_P1 = '🔴', C4_P2 = '🟡';

function startConnect4(channelId, starterId, challengedId = null) {
  STATE.games[channelId] = {
    type: 'connect4',
    askerId: starterId,
    multiplayer: true,
    phase: 'waiting', // 'waiting' (for opponent), 'playing', 'done'
    players: [starterId],
    challengedId: challengedId || null, // if set, only this user can join
    board: Array(C4_COLS * C4_ROWS).fill(' '), // row-major, top to bottom
    turn: 0, // index into players
    channelId, startedAt: Date.now(),
  };
  save();
  return STATE.games[channelId];
}

function c4BoardEmbed(game, statusLine, color = 0x3AA2FF) {
  const lines = [];
  for (let r = 0; r < C4_ROWS; r++) {
    let row = '';
    for (let c = 0; c < C4_COLS; c++) {
      const v = game.board[r * C4_COLS + c];
      row += v === 'A' ? C4_P1 : v === 'B' ? C4_P2 : C4_EMPTY;
    }
    lines.push(row);
  }
  lines.push('1️⃣2️⃣3️⃣4️⃣5️⃣6️⃣7️⃣');
  const playersLine = game.players.length === 2
    ? `${C4_P1} <@${game.players[0]}>   vs   ${C4_P2} <@${game.players[1]}>`
    : `${C4_P1} <@${game.players[0]}>   vs   (waiting for player 2)`;
  return new EmbedBuilder()
    .setTitle('Connect 4')
    .setDescription([statusLine || '', '', playersLine, '', lines.join('\n')].filter(s => s !== undefined).join('\n'))
    .setColor(color)
    .setFooter({ text: 'drop a piece by typing a column number 1-7, "stop" to quit' });
}

function c4Drop(game, col) {
  // returns row index where piece landed, or -1 if column full
  for (let r = C4_ROWS - 1; r >= 0; r--) {
    const idx = r * C4_COLS + col;
    if (game.board[idx] === ' ') { game.board[idx] = (game.turn === 0 ? 'A' : 'B'); return r; }
  }
  return -1;
}

function c4CheckWin(game, lastRow, lastCol) {
  const mark = game.board[lastRow * C4_COLS + lastCol];
  if (mark === ' ') return false;
  const dirs = [[0,1],[1,0],[1,1],[1,-1]]; // horizontal, vertical, diag\, diag/
  for (const [dr, dc] of dirs) {
    let count = 1;
    for (let k = 1; k < 4; k++) {
      const r = lastRow + dr*k, c = lastCol + dc*k;
      if (r<0||r>=C4_ROWS||c<0||c>=C4_COLS) break;
      if (game.board[r*C4_COLS+c] === mark) count++; else break;
    }
    for (let k = 1; k < 4; k++) {
      const r = lastRow - dr*k, c = lastCol - dc*k;
      if (r<0||r>=C4_ROWS||c<0||c>=C4_COLS) break;
      if (game.board[r*C4_COLS+c] === mark) count++; else break;
    }
    if (count >= 4) return true;
  }
  return false;
}

function c4Full(game) { return game.board.every(c => c !== ' '); }

function processConnect4(game, input, authorId) {
  // Waiting-for-opponent phase: accept "join" / "in" from anyone except the starter
  if (game.phase === 'waiting') {
    if (/^(?:join|in|me|im\s+in|ill\s+play)\b/i.test(String(input).trim())) {
      if (authorId === game.askerId) return null; // starter can't join themselves
      if (game.challengedId && authorId !== game.challengedId) return null; // someone else, ignore
      game.players.push(authorId);
      game.phase = 'playing';
      save();
      return { embeds: [c4BoardEmbed(game, `<@${authorId}> joined — your move <@${game.players[0]}>`)] };
    }
    return null; // ignore other chatter while waiting
  }
  if (game.phase !== 'playing') return null;

  // Only the current player can drop a piece
  const currentId = game.players[game.turn];
  if (authorId !== currentId) return null; // someone else typed, ignore (Bobby can't even tell — silent)

  const m = String(input).trim().match(/^([1-7])$/);
  if (!m) return null; // not a column number, let chat flow
  const col = Number(m[1]) - 1;
  const row = c4Drop(game, col);
  if (row === -1) return { embeds: [c4BoardEmbed(game, `column ${col + 1} is full, pick another`)] };
  if (c4CheckWin(game, row, col)) {
    const winner = game.players[game.turn];
    const final = c4BoardEmbed(game, `🎉 <@${winner}> wins`, 0x57F287);
    delete STATE.games[game.channelId]; save();
    return { embeds: [final], ended: true };
  }
  if (c4Full(game)) {
    const final = c4BoardEmbed(game, `board full — it's a draw`, 0xFAA61A);
    delete STATE.games[game.channelId]; save();
    return { embeds: [final], ended: true };
  }
  game.turn = 1 - game.turn;
  save();
  return { embeds: [c4BoardEmbed(game, `<@${game.players[game.turn]}>'s turn`)] };
}

// ===== HIGHER / LOWER =====
// Bobby picks a number 1-100; anyone in the channel can guess. He says higher/lower; whoever lands it wins.

function startHigherLower(channelId, askerId) {
  STATE.games[channelId] = {
    type: 'higherlower', askerId, multiplayer: true,
    target: 1 + Math.floor(Math.random() * 100),
    low: 1, high: 100, guesses: 0,
    channelId, startedAt: Date.now(),
  };
  save();
  return STATE.games[channelId];
}

function processHigherLower(game, input, authorId) {
  const m = String(input).trim().match(/^(-?\d{1,3})$/);
  if (!m) return null; // ignore non-numeric chatter
  const n = Number(m[1]);
  if (n < 1 || n > 100) return null;
  game.guesses++;
  if (n === game.target) {
    delete STATE.games[game.channelId]; save();
    return { content: `🎉 <@${authorId}> got it, the number was **${n}** (took ${game.guesses} guess${game.guesses === 1 ? '' : 'es'})`, ended: true };
  }
  if (n < game.target) {
    if (n > game.low) game.low = n;
    save();
    return { content: `<@${authorId}> — **${n}** is too low (range: ${game.low}–${game.high})` };
  }
  if (n < game.high) game.high = n;
  save();
  return { content: `<@${authorId}> — **${n}** is too high (range: ${game.low}–${game.high})` };
}

// ===== GROUP HANGMAN =====
// Free-chat hangman: Bobby observes the channel but ONLY treats single-letter messages as guesses.
// Everyone can talk freely; whoever lands the winning letter wins the round. Scores per-player.

function startGroupHangman(channelId, askerId) {
  const word = HANGMAN_WORDS[Math.floor(Math.random() * HANGMAN_WORDS.length)];
  STATE.games[channelId] = {
    type: 'group_hangman', askerId, multiplayer: true, passive: true, // passive: only consume single-letter input
    word,
    correct: [], wrong: [], misses: 0,
    scores: {},        // userId -> count of correct letters guessed
    contributors: {},  // letter -> userId who guessed it (for credit on win)
    channelId, startedAt: Date.now(),
  };
  save();
  return STATE.games[channelId];
}

function groupHangmanDisplay(game) {
  return game.word.split('').map(c => game.correct.includes(c) ? c : '-').join(' ');
}

function groupHangmanEmbed(game, statusLine, color = 0x3AA2FF) {
  const scoreLines = Object.entries(game.scores)
    .sort((a, b) => b[1] - a[1])
    .map(([uid, n]) => `<@${uid}>: ${n}`)
    .join(' · ') || '(nobody has guessed yet)';
  const desc = [
    statusLine || '',
    '```',
    `word:    ${groupHangmanDisplay(game)}`,
    `correct: ${game.correct.join(' ') || '(none)'}`,
    `wrong:   ${game.wrong.join(' ') || '(none)'}`,
    `misses:  ${game.misses}/6`,
    '```',
    `**scores:** ${scoreLines}`,
  ].filter(Boolean).join('\n');
  return new EmbedBuilder()
    .setTitle('Group Hangman')
    .setDescription(desc)
    .setColor(color)
    .setFooter({ text: 'anyone can guess — just type a single letter. type "stop" to end the round' });
}

function processGroupHangman(game, input, authorId) {
  const t = String(input).trim();
  // Hard filter: only single A-Z messages count. Everything else returns null = let chat flow normally.
  if (!/^[a-zA-Z]$/.test(t)) return null;
  const letter = t.toUpperCase();
  if (game.correct.includes(letter) || game.wrong.includes(letter)) return null; // silent on repeats
  if (game.word.includes(letter)) {
    game.correct.push(letter);
    game.contributors[letter] = authorId;
    game.scores[authorId] = (game.scores[authorId] || 0) + 1;
    const won = game.word.split('').every(c => game.correct.includes(c));
    save();
    if (won) {
      const final = groupHangmanEmbed(game, `🎉 <@${authorId}> landed the last letter — word was **${game.word}**`, 0x57F287);
      delete STATE.games[game.channelId]; save();
      return { embeds: [final], ended: true };
    }
    return { embeds: [groupHangmanEmbed(game, `<@${authorId}> guessed **${letter}** — in there`)] };
  }
  game.wrong.push(letter);
  game.misses++;
  save();
  if (game.misses >= 6) {
    const final = groupHangmanEmbed(game, `out of misses — word was **${game.word}**`, 0xED4245);
    delete STATE.games[game.channelId]; save();
    return { embeds: [final], ended: true };
  }
  return { embeds: [groupHangmanEmbed(game, `<@${authorId}> guessed **${letter}** — nope`)] };
}

// ===== CATEGORIES RACE =====
// Bobby drops a prompt like "name an animal starting with B". First 5 unique correct-shaped answers
// in chat each score a point. After 30s or 5 answers (whichever first), Bobby calls next round.

const CATEGORIES = [
  { name: 'animals', items: ['dog','cat','bear','wolf','tiger','lion','elephant','giraffe','panda','koala','zebra','horse','rabbit','fox','deer','moose','squirrel','beaver','otter','seal','dolphin','whale','shark','penguin','eagle','hawk','owl','parrot','sparrow','duck','goose','swan','crow','raven','snake','lizard','turtle','frog','toad','bee','ant','spider','butterfly','dragonfly','octopus','crab','lobster','shrimp','jellyfish','starfish','seahorse','clam','oyster'] },
  { name: 'foods', items: ['pizza','burger','taco','sushi','pasta','salad','soup','bread','cheese','butter','rice','noodles','curry','steak','chicken','bacon','egg','omelette','pancake','waffle','donut','cookie','cake','pie','ice cream','chocolate','candy','popcorn','chips','fries','sandwich','wrap','ramen','sashimi','tempura','dumpling','spring roll','kebab','falafel','hummus','avocado','salmon','tuna','shrimp','crab','lobster'] },
  { name: 'countries', items: ['canada','mexico','brazil','argentina','chile','peru','colombia','venezuela','germany','france','italy','spain','portugal','greece','sweden','norway','finland','denmark','netherlands','belgium','poland','russia','ukraine','turkey','egypt','morocco','nigeria','kenya','south africa','china','japan','korea','thailand','vietnam','indonesia','philippines','india','pakistan','iran','iraq','israel','jordan','saudi arabia','australia','new zealand'] },
  { name: 'sports', items: ['soccer','football','basketball','baseball','hockey','tennis','golf','cricket','rugby','volleyball','swimming','running','cycling','boxing','wrestling','karate','judo','taekwondo','skiing','snowboarding','surfing','skateboarding','climbing','archery','fencing','rowing','sailing','diving','gymnastics','figure skating','curling','bowling','darts','pool','billiards','chess','poker'] },
  { name: 'fruits', items: ['apple','banana','orange','grape','strawberry','blueberry','raspberry','blackberry','pineapple','mango','peach','pear','plum','cherry','watermelon','melon','cantaloupe','kiwi','lemon','lime','grapefruit','coconut','papaya','passion fruit','dragon fruit','lychee','pomegranate','fig','date','apricot','nectarine','avocado'] },
  { name: 'colors', items: ['red','orange','yellow','green','blue','purple','pink','black','white','gray','brown','tan','beige','cream','ivory','silver','gold','bronze','copper','navy','teal','turquoise','cyan','magenta','crimson','scarlet','maroon','burgundy','olive','lime','mint','sage','forest','emerald','lavender','violet','indigo','rose','peach','coral','salmon'] },
];
const CATEGORIES_LETTERS = 'ABCDEFGHIJKLMNOPRSTW'; // skip rare starters

function startCategories(channelId, askerId) {
  STATE.games[channelId] = {
    type: 'categories', askerId, multiplayer: true, passive: true,
    round: 0, scores: {},
    current: null, // { category, letter, accepted: Map<answerKey, userId> }
    channelId, startedAt: Date.now(),
  };
  save();
  return STATE.games[channelId];
}

function nextCategoryRound(game) {
  const cat = CATEGORIES[Math.floor(Math.random() * CATEGORIES.length)];
  const letter = CATEGORIES_LETTERS[Math.floor(Math.random() * CATEGORIES_LETTERS.length)];
  game.round++;
  game.current = { category: cat.name, letter, items: cat.items, accepted: {} };
  save();
}

function categoriesEmbed(game, statusLine, color = 0x3AA2FF) {
  const scoreLines = Object.entries(game.scores)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([uid, n]) => `<@${uid}>: ${n}`)
    .join(' · ') || '(no points yet)';
  const c = game.current;
  const desc = [
    statusLine || '',
    '',
    c ? `**Round ${game.round}** — name a **${c.category}** starting with **${c.letter}**` : '',
    c ? `_first 5 unique correct answers score 1 point each_` : '',
    '',
    `**scores:** ${scoreLines}`,
  ].filter(s => s !== undefined).join('\n');
  return new EmbedBuilder()
    .setTitle('Categories Race')
    .setDescription(desc)
    .setColor(color)
    .setFooter({ text: 'type your answer, "next" for next round, "stop" to end' });
}

function processCategories(game, input, authorId) {
  const t = String(input).trim().toLowerCase();
  if (!t) return null;
  if (/^next(\s+round)?$/i.test(t) && authorId === game.askerId) {
    nextCategoryRound(game);
    return { embeds: [categoriesEmbed(game, 'new round')] };
  }
  // Filter: don't try to parse long sentences as answers — only short tokens
  if (t.length > 30 || /\s{2,}/.test(t)) return null;
  if (!game.current) return null;
  const c = game.current;
  // must start with the round's letter
  if (!t.startsWith(c.letter.toLowerCase())) return null;
  // must be in the items list
  if (!c.items.includes(t)) return null;
  // must be unique
  if (c.accepted[t]) return null;
  c.accepted[t] = authorId;
  game.scores[authorId] = (game.scores[authorId] || 0) + 1;
  save();
  const filled = Object.keys(c.accepted).length;
  if (filled >= 5) {
    nextCategoryRound(game);
    return { embeds: [categoriesEmbed(game, `<@${authorId}> got **${t}** — round complete (5/5), new round`)] };
  }
  return { embeds: [categoriesEmbed(game, `<@${authorId}> got **${t}** (${filled}/5)`)] };
}

// ===== BOBBY'S PANEL JUDGE =====
// Bobby drops a hot-take question, players submit their takes in chat, Bobby (LLM) picks the
// best take and roasts the worst one. One round per "play".

const PANEL_QUESTIONS = [
  'pineapple on pizza — yes or no, and defend it',
  'cereal then milk, or milk then cereal',
  'whats the most overrated movie of all time',
  'should the toilet paper roll go over or under',
  'best pizza topping (no pineapple debate allowed)',
  'whats the worst snack everyone pretends to like',
  'is a hot dog a sandwich',
  'whats overrated: coffee, beer, or both',
  'best season of the year and why',
  'should socks be worn with sandals',
  'whats the most useless app on your phone',
  'window seat or aisle seat',
  'best fast food chain',
  'whats a movie that everyone loves but is actually bad',
  'is water wet',
];

function startPanelJudge(channelId, askerId) {
  STATE.games[channelId] = {
    type: 'panel_judge', askerId, multiplayer: true, passive: true,
    phase: 'collecting', // 'collecting' | 'judging' | 'done'
    question: PANEL_QUESTIONS[Math.floor(Math.random() * PANEL_QUESTIONS.length)],
    submissions: {}, // userId -> { name, text }
    channelId, startedAt: Date.now(),
  };
  save();
  return STATE.games[channelId];
}

function panelEmbed(game, statusLine, color = 0x3AA2FF) {
  const subs = Object.entries(game.submissions);
  const desc = [
    statusLine || '',
    '',
    `**HOT TAKE:** ${game.question}`,
    '',
    subs.length
      ? '_submissions so far:_\n' + subs.map(([uid, s]) => `• <@${uid}>: ${s.text}`).join('\n')
      : '_no submissions yet — drop your take_',
  ].filter(s => s !== undefined).join('\n');
  return new EmbedBuilder()
    .setTitle("Bobby's Panel Judge")
    .setDescription(desc)
    .setColor(color)
    .setFooter({ text: 'type your take. starter can type "judge" to lock in and get bobby\'s verdict, "stop" to cancel' });
}

async function processPanelJudge(game, input, authorId, message) {
  const t = String(input).trim();
  if (!t) return null;
  if (game.phase === 'collecting') {
    if (/^judge$/i.test(t) && authorId === game.askerId) {
      if (Object.keys(game.submissions).length < 2) {
        return { content: 'need at least 2 takes before i can judge' };
      }
      game.phase = 'judging';
      save();
      // Call Bobby's brain to pick a winner + roast the worst
      try {
        const subs = Object.entries(game.submissions).map(([uid, s], i) => `${i + 1}) ${s.name}: ${s.text}`).join('\n');
        const prompt = `Hot take question: "${game.question}"

Submissions:
${subs}

Pick the BEST take (the one with the most reasonable / well-defended position) and roast the WORST take playfully (not mean-spirited).
Output ONE JSON object only:
{"winner": <1-based index>, "winnerReason": "<one short line>", "loser": <1-based index>, "loserRoast": "<one short playful jab>"}
- Keep both lines under 120 chars
- casual lowercase, the way bobby talks`;
        const api = message.client.ollamaApi;
        if (!api || !api.callOllama) throw new Error('ollama api not ready');
        const raw = await api.callOllama(prompt, [], { actionsAllowed: false });
        let parsed = api.safeParseJson(raw);
        if (!parsed) {
          const objs = api.extractJsonObjects ? api.extractJsonObjects(String(raw || '')) : [];
          parsed = objs.find(o => 'winner' in o);
        }
        if (!parsed || typeof parsed.winner !== 'number') throw new Error('bobby returned bad JSON');
        const subsArr = Object.entries(game.submissions);
        const winnerEntry = subsArr[parsed.winner - 1];
        const loserEntry  = subsArr[parsed.loser - 1];
        const lines = [];
        if (winnerEntry) lines.push(`🏆 **winner:** <@${winnerEntry[0]}> — ${String(parsed.winnerReason || '').slice(0, 200)}`);
        if (loserEntry && loserEntry !== winnerEntry) lines.push(`💀 **roast:** <@${loserEntry[0]}> — ${String(parsed.loserRoast || '').slice(0, 200)}`);
        delete STATE.games[game.channelId]; save();
        return { embeds: [
          new EmbedBuilder()
            .setTitle("Bobby's Panel Verdict")
            .setDescription(`**${game.question}**\n\n${lines.join('\n')}`)
            .setColor(0x57F287)
        ], ended: true };
      } catch (e) {
        console.error('panel judge LLM error', e);
        delete STATE.games[game.channelId]; save();
        return { content: `couldnt judge it, bobbys brain hiccupped (${e.message || 'error'}) — ending round` , ended: true };
      }
    }
    // Otherwise treat the message as a submission (one per user — latest wins)
    if (t.length > 280) return null; // too long to be a take, ignore
    const member = message.member;
    const knownName = (typeof message.client.ollamaApi?.getKnownName === 'function')
      ? null // we'll use displayName for panel context to keep it simple
      : null;
    const name = (member && member.displayName) || message.author.username || 'someone';
    game.submissions[authorId] = { name, text: t.slice(0, 280) };
    save();
    return { embeds: [panelEmbed(game, `<@${authorId}> dropped a take`)] };
  }
  return null;
}

// ===== MAFIA =====
// Sign-up phase → role assignment via DM → night/day cycle until win condition.
// Simplified: just villagers + mafia (no special roles). 4-12 players.

function startMafia(channelId, askerId) {
  STATE.games[channelId] = {
    type: 'mafia', askerId, multiplayer: true, passive: true,
    phase: 'signup', // 'signup' | 'night' | 'day' | 'voting' | 'done'
    players: [askerId],         // userIds in the game
    alive: [askerId],           // subset of players still alive
    roles: {},                  // userId -> 'mafia' | 'villager'
    nightTargets: {},           // mafia userId -> target userId
    dayVotes: {},               // userId -> target userId
    day: 0,
    channelId, startedAt: Date.now(),
  };
  save();
  return STATE.games[channelId];
}

function mafiaEmbed(game, statusLine, color = 0x3AA2FF) {
  const aliveLine = game.alive.length ? game.alive.map(id => `<@${id}>`).join(' · ') : '(none)';
  const desc = [
    statusLine || '',
    '',
    `**phase:** ${game.phase}${game.day ? ` (day ${game.day})` : ''}`,
    `**alive (${game.alive.length}/${game.players.length}):** ${aliveLine}`,
  ].filter(Boolean).join('\n');
  return new EmbedBuilder()
    .setTitle('Mafia')
    .setDescription(desc)
    .setColor(color)
    .setFooter({ text: 'type "join" in signup. during day, "vote @user". "stop" to abort the whole game.' });
}

async function assignMafiaRoles(game, client) {
  // 1 mafia for 4-6 players, 2 for 7-10, 3 for 11+
  const n = game.players.length;
  const numMafia = n <= 6 ? 1 : n <= 10 ? 2 : 3;
  const shuffled = [...game.players].sort(() => Math.random() - 0.5);
  const mafia = new Set(shuffled.slice(0, numMafia));
  for (const uid of game.players) {
    game.roles[uid] = mafia.has(uid) ? 'mafia' : 'villager';
  }
  // DM each player their role
  for (const uid of game.players) {
    try {
      const u = await client.users.fetch(uid).catch(() => null);
      if (!u) continue;
      const role = game.roles[uid];
      if (role === 'mafia') {
        const teammates = [...mafia].filter(x => x !== uid);
        const tmLine = teammates.length
          ? `your fellow mafia: ${teammates.map(id => `<@${id}>`).join(', ')}`
          : 'youre the only mafia';
        await u.send(`🔪 you are **MAFIA** in the mafia game in <#${game.channelId}>.\n${tmLine}\n\nat night, DM me your target's user ID (or @mention them in the channel) by typing \`kill <userId>\` here. majority of mafia votes wins; ties resolved randomly.`).catch(() => {});
      } else {
        await u.send(`🧑‍🌾 you are a **VILLAGER** in the mafia game in <#${game.channelId}>.\nsurvive the night and figure out who the mafia is during the day. vote them out before they outnumber you.`).catch(() => {});
      }
    } catch (e) {}
  }
  save();
}

function mafiaCheckWin(game) {
  const aliveMafia = game.alive.filter(id => game.roles[id] === 'mafia').length;
  const aliveVill  = game.alive.filter(id => game.roles[id] === 'villager').length;
  if (aliveMafia === 0) return 'villagers';
  if (aliveMafia >= aliveVill) return 'mafia';
  return null;
}

async function mafiaStartNight(game, message) {
  game.phase = 'night';
  game.nightTargets = {};
  save();
  const liveMafia = game.alive.filter(id => game.roles[id] === 'mafia');
  await message.channel.send({ embeds: [mafiaEmbed(game, `🌙 night falls — mafia, DM me your kill target (type \`kill @user\` or \`kill <id>\`)`)] }).catch(() => {});
  // Also DM each live mafioso a reminder
  for (const uid of liveMafia) {
    try {
      const u = await message.client.users.fetch(uid).catch(() => null);
      if (!u) continue;
      const liveOthers = game.alive.filter(id => id !== uid).map(id => `<@${id}> (${id})`).join(', ');
      await u.send(`🔪 night phase in <#${game.channelId}>. reply here with \`kill <userId>\` to vote on tonight's victim.\nalive targets: ${liveOthers}`).catch(() => {});
    } catch (e) {}
  }
}

async function mafiaResolveNight(game, message) {
  // Tally mafia votes
  const tally = {};
  for (const [, target] of Object.entries(game.nightTargets)) {
    tally[target] = (tally[target] || 0) + 1;
  }
  let victim = null, max = 0;
  for (const [t, c] of Object.entries(tally)) { if (c > max) { max = c; victim = t; } }
  if (!victim) {
    await message.channel.send('🌙 no kill was decided overnight, peaceful morning').catch(() => {});
  } else {
    game.alive = game.alive.filter(id => id !== victim);
    const role = game.roles[victim] || 'unknown';
    await message.channel.send(`☀️ morning — <@${victim}> was killed in the night. they were a **${role}**.`).catch(() => {});
  }
  save();
  const winner = mafiaCheckWin(game);
  if (winner) return mafiaEnd(game, message, winner);
  // Start day phase
  game.phase = 'day';
  game.day++;
  game.dayVotes = {};
  save();
  await message.channel.send({ embeds: [mafiaEmbed(game, `☀️ day ${game.day} — discuss and vote. type \`vote @user\` to vote them out. majority needed.`)] }).catch(() => {});
}

async function mafiaResolveDay(game, message) {
  // Tally day votes
  const tally = {};
  for (const [, target] of Object.entries(game.dayVotes)) {
    tally[target] = (tally[target] || 0) + 1;
  }
  let lynched = null, max = 0;
  for (const [t, c] of Object.entries(tally)) { if (c > max) { max = c; lynched = t; } }
  if (!lynched) {
    await message.channel.send('🪓 no votes — day ends with no lynching').catch(() => {});
  } else {
    game.alive = game.alive.filter(id => id !== lynched);
    const role = game.roles[lynched] || 'unknown';
    await message.channel.send(`🪓 the village has spoken — <@${lynched}> was lynched. they were a **${role}**.`).catch(() => {});
  }
  save();
  const winner = mafiaCheckWin(game);
  if (winner) return mafiaEnd(game, message, winner);
  await mafiaStartNight(game, message);
}

async function mafiaEnd(game, message, winner) {
  const mafiaList = game.players.filter(id => game.roles[id] === 'mafia').map(id => `<@${id}>`).join(', ');
  const text = winner === 'villagers'
    ? `🎉 **villagers win** — all mafia eliminated. mafia were: ${mafiaList}`
    : `🔪 **mafia wins** — they outnumber the villagers. mafia were: ${mafiaList}`;
  delete STATE.games[game.channelId]; save();
  await message.channel.send({ embeds: [
    new EmbedBuilder().setTitle('Mafia — game over').setDescription(text).setColor(winner === 'villagers' ? 0x57F287 : 0xED4245)
  ] }).catch(() => {});
}

async function processMafia(game, input, authorId, message) {
  const t = String(input).trim();
  if (!t) return null;

  if (game.phase === 'signup') {
    if (/^(?:join|in|im\s+in|ill\s+play)$/i.test(t)) {
      if (game.players.includes(authorId)) return null;
      if (game.players.length >= 12) return { content: 'mafia is full (12 max)' };
      game.players.push(authorId);
      game.alive.push(authorId);
      save();
      return { embeds: [mafiaEmbed(game, `<@${authorId}> joined (${game.players.length}/12, min 4)`)] };
    }
    if (/^(?:start|begin|go|lets\s+go|launch)$/i.test(t) && authorId === game.askerId) {
      if (game.players.length < 4) return { content: 'need at least 4 players to start mafia' };
      await assignMafiaRoles(game, message.client);
      await mafiaStartNight(game, message);
      return null; // mafiaStartNight already posted to channel
    }
    return null;
  }

  if (game.phase === 'day') {
    const voteMatch = t.match(/^vote\s+<@!?(\d+)>$/i) || t.match(/^vote\s+(\d{17,19})$/i);
    if (!voteMatch) return null;
    if (!game.alive.includes(authorId)) return { content: `<@${authorId}> youre dead, no voting from the grave` };
    const target = voteMatch[1];
    if (!game.alive.includes(target)) return { content: `cant vote dead players` };
    game.dayVotes[authorId] = target;
    save();
    const voters = Object.keys(game.dayVotes).length;
    const needed = Math.ceil(game.alive.length / 2);
    if (voters >= game.alive.length) {
      await mafiaResolveDay(game, message);
      return null;
    }
    return { content: `<@${authorId}> voted for <@${target}> (${voters}/${game.alive.length} voted, ${needed} needed for majority)` };
  }

  return null;
}

// Handle mafia night kill votes (always via DM)
async function handleMafiaDM(message) {
  // Find a mafia game where the author is alive and mafia
  for (const [chId, g] of Object.entries(STATE.games)) {
    if (g.type !== 'mafia' || g.phase !== 'night') continue;
    if (g.roles[message.author.id] !== 'mafia') continue;
    if (!g.alive.includes(message.author.id)) continue;
    const t = String(message.content || '').trim();
    const m = t.match(/^kill\s+<@!?(\d+)>$/i) || t.match(/^kill\s+(\d{17,19})$/i);
    if (!m) {
      await message.reply('reply with `kill @user` or `kill <userId>`').catch(() => {});
      return true;
    }
    const target = m[1];
    if (!g.alive.includes(target)) {
      await message.reply('not a valid alive target').catch(() => {});
      return true;
    }
    g.nightTargets[message.author.id] = target;
    save();
    await message.reply(`logged: kill <@${target}>`).catch(() => {});
    // If all live mafia have voted, resolve night
    const liveMafia = g.alive.filter(id => g.roles[id] === 'mafia');
    if (liveMafia.every(uid => g.nightTargets[uid])) {
      const guild = message.client.guilds.cache.get(g.channelId.split('-')[0]) || null;
      // We need the actual channel object — fetch via client
      const ch = await message.client.channels.fetch(chId).catch(() => null);
      if (ch) {
        // Synthesize a minimal message-like object for mafiaResolveNight (it only uses .channel.send and .client)
        await mafiaResolveNight(g, { channel: ch, client: message.client });
      }
    }
    return true;
  }
  return false;
}

async function startGame(message, type) {
  const channelId = message.channel.id;
  const askerId = message.author.id;
  if (type === 'hangman') {
    const g = startHangman(channelId, askerId);
    await message.reply({
      content: `alright hangman, picked a ${g.word.length} letter word`,
      embeds: [hangmanEmbed(g, 'guess a letter')],
    }).catch(() => {});
    return;
  }
  if (type === 'tictactoe') {
    const g = startTicTacToe(channelId, askerId);
    await message.reply({
      content: `bet, tic tac toe, you're X i'm O`,
      embeds: [tttEmbed(g, 'pick a spot 1-9')],
    }).catch(() => {});
    return;
  }
  if (type === 'rps') {
    startRps(channelId, askerId);
    await message.reply(`rps, type rock, paper, or scissors, "stop" to end`).catch(() => {});
    return;
  }
  if (type === 'trivia') {
    const g = startTrivia(channelId, askerId);
    await message.reply({
      content: `trivia time, answers can be typed however, "stop" to end`,
      embeds: [triviaEmbed(g, '')],
    }).catch(() => {});
    return;
  }
  if (type === 'wordle') {
    const g = startWordle(channelId, askerId);
    await message.reply({
      content: `wordle, pick a 5 letter word`,
      embeds: [wordleEmbed(g, '')],
    }).catch(() => {});
    return;
  }
  if (type === 'connect4') {
    // Detect optional @mention as the challenged opponent
    const mentioned = message.mentions?.users?.filter(u => u.id !== message.client.user.id && u.id !== askerId).first();
    const g = startConnect4(channelId, askerId, mentioned?.id || null);
    const waitText = mentioned
      ? `connect 4 — <@${mentioned.id}>, type "in" to accept`
      : `connect 4 — anyone wanna play? type "in" to join as player 2`;
    await message.reply({ content: waitText, embeds: [c4BoardEmbed(g, '')] }).catch(() => {});
    return;
  }
  if (type === 'higherlower') {
    startHigherLower(channelId, askerId);
    await message.reply(`higher or lower — im thinking of a number 1-100. anyone, type a guess. "stop" to end`).catch(() => {});
    return;
  }
  if (type === 'group_hangman') {
    const g = startGroupHangman(channelId, askerId);
    await message.reply({
      content: `group hangman — i picked a ${g.word.length} letter word, anyone can guess by typing a single letter. chat freely otherwise`,
      embeds: [groupHangmanEmbed(g, '')],
    }).catch(() => {});
    return;
  }
  if (type === 'categories') {
    const g = startCategories(channelId, askerId);
    nextCategoryRound(g);
    await message.reply({
      content: `categories race — first 5 unique correct answers each round score 1 point. "next" to skip, "stop" to end`,
      embeds: [categoriesEmbed(g, '')],
    }).catch(() => {});
    return;
  }
  if (type === 'panel_judge') {
    const g = startPanelJudge(channelId, askerId);
    await message.reply({
      content: `panel judge — drop your hot take below. when everyone's in, the starter types "judge" and i'll pick the best take`,
      embeds: [panelEmbed(g, '')],
    }).catch(() => {});
    return;
  }
  if (type === 'mafia') {
    const g = startMafia(channelId, askerId);
    await message.reply({
      content: `mafia — type **join** to sign up (need 4 to start, max 12). when ready, the starter types **start**`,
      embeds: [mafiaEmbed(g, '')],
    }).catch(() => {});
    return;
  }
}

async function handleInput(message, content, game) {
  game.channelId = message.channel.id;
  const authorId = message.author.id;
  let result;
  if      (game.type === 'hangman')        result = processHangman(game, content);
  else if (game.type === 'tictactoe')      result = processTicTacToe(game, content);
  else if (game.type === 'rps')            result = processRps(game, content);
  else if (game.type === 'trivia')         result = processTrivia(game, content);
  else if (game.type === 'wordle')         result = processWordle(game, content);
  else if (game.type === 'connect4')       result = processConnect4(game, content, authorId);
  else if (game.type === 'higherlower')    result = processHigherLower(game, content, authorId);
  else if (game.type === 'group_hangman')  result = processGroupHangman(game, content, authorId);
  else if (game.type === 'categories')     result = processCategories(game, content, authorId);
  else if (game.type === 'panel_judge')    result = await processPanelJudge(game, content, authorId, message);
  else if (game.type === 'mafia')          result = await processMafia(game, content, authorId, message);
  else return false;
  if (!result) return false;
  const payload = {};
  if (result.content) payload.content = result.content;
  if (result.embeds) payload.embeds = result.embeds;
  if (!payload.content && !payload.embeds) return true; // game consumed but no message to send
  await message.reply(payload).catch(() => {});
  return true;
}

async function endGame(message, game) {
  const type = game.type;
  delete STATE.games[message.channel.id];
  save();
  await message.reply(`ok, ended the ${type} game`).catch(() => {});
}

async function tryHandle(message, content) {
  const channelId = message.channel.id;
  const askerId = message.author.id;

  // Any message in a channel with an active game counts as activity — bumps the idle timer so
  // the sweeper doesn't auto-stop a game where people are still chatting around it.
  if (STATE.games[channelId]) {
    STATE.games[channelId].lastActivityAt = Date.now();
  }

  // "what games do you have" / "list games" / etc. — always serve the canonical embed instead of letting
  // the LLM hallucinate the list. Only when no game is currently active in this channel (so we don't
  // interrupt an in-progress game where someone asks something tangential).
  if (!STATE.games[channelId] && LIST_GAMES_RE.test(content)) {
    await message.reply({ embeds: [listGamesEmbed()] }).catch(() => {});
    return true;
  }

  const game = getGame(channelId, askerId);
  if (game && STOP_RE.test(content)) {
    // Only the original starter can hard-stop a group game; otherwise stop only ends solo games
    if (!game.multiplayer || game.askerId === askerId) {
      await endGame(message, game);
      return true;
    }
  }
  if (game) {
    const consumed = await handleInput(message, content, game);
    // Passive games return false when input didn't match their filter — let chat flow normally
    if (consumed) return true;
    if (!game.passive) return true; // non-passive solo games consume everything
    // passive game + nothing matched → fall through, let normal flow handle the message
  }
  const intent = detectStartIntent(content);
  if (intent) {
    const existing = STATE.games[channelId];
    if (existing) {
      await message.reply(`<@${existing.askerId}> is already playing ${existing.type} in here, wait til they finish or type "stop"`).catch(() => {});
      return true;
    }
    await startGame(message, intent);
    // Stamp activity so a freshly-started game gets the full idle window before being swept.
    if (STATE.games[channelId]) STATE.games[channelId].lastActivityAt = Date.now();
    return true;
  }
  return false;
}

// ===== Idle-game auto-stop sweeper =====
// Any game with no channel activity for its idle limit gets auto-ended. Channel activity is bumped
// in tryHandle whenever ANY message lands in a channel with an active game (so silent abandonment
// is the only thing that ages out). Fires every 20s.
const IDLE_LIMIT_MS = 60 * 1000;
// Per-type overrides — hangman variants give players longer to think between guesses.
const IDLE_LIMIT_BY_TYPE = {
  hangman:       5 * 60 * 1000,
  group_hangman: 5 * 60 * 1000,
};

function initGames(client) {
  const tick = async () => {
    try {
      const now = Date.now();
      const stale = [];
      for (const [channelId, g] of Object.entries(STATE.games)) {
        const last = g.lastActivityAt || g.startedAt || 0;
        const limit = IDLE_LIMIT_BY_TYPE[g.type] || IDLE_LIMIT_MS;
        if (now - last > limit) stale.push({ channelId, type: g.type, askerId: g.askerId, limit });
      }
      for (const s of stale) {
        delete STATE.games[s.channelId];
        try {
          const ch = await client.channels.fetch(s.channelId).catch(() => null);
          if (ch && ch.send) {
            const mins = Math.round(s.limit / 60000);
            const dur = mins <= 1 ? 'a minute' : `${mins} minutes`;
            await ch.send(`auto-stopped the ${s.type} game — nobody said anything for ${dur}`).catch(() => {});
          }
        } catch (e) {}
        console.log(`[games] auto-stopped idle ${s.type} in channel ${s.channelId} (starter ${s.askerId})`);
      }
      if (stale.length) save();
    } catch (e) { console.error('idle game sweeper error', e); }
  };
  setInterval(tick, 20 * 1000);
}

function hasActiveGameForUser(channelId, userId) {
  return !!getGame(channelId, userId);
}

function getActiveGame(channelId) { return STATE.games[channelId] || null; }
function endGameForChannel(channelId) { delete STATE.games[channelId]; save(); }
function endAllGames() {
  const summary = Object.entries(STATE.games).map(([channelId, g]) => ({ channelId, type: g.type, askerId: g.askerId }));
  STATE.games = {};
  save();
  return summary;
}

module.exports = { tryHandle, hasActiveGameForUser, getActiveGame, endGameForChannel, endAllGames, handleMafiaDM, LIST_GAMES_RE, listGamesEmbed, initGames };
