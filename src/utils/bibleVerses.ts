export type BibleVerseTheme =
  | 'Hope'
  | 'Love'
  | 'Forgiveness'
  | 'Strength'
  | 'Joy'
  | 'Counsel and Wisdom';

export interface BibleVerseEntry {
  text: string;
  reference: string;
  theme: BibleVerseTheme;
}

/**
 * Curated static collection of uplifting Bible verses across the 6 core themes.
 * Stored statically in code to require zero database storage or reads.
 */
export const BIBLE_VERSES: readonly BibleVerseEntry[] = [
  // Hope
  {
    theme: 'Hope',
    reference: 'Jeremiah 29:11',
    text: 'For I know the plans I have for you, declares the Lord, plans for welfare and not for evil, to give you a future and a hope.',
  },
  {
    theme: 'Hope',
    reference: 'Romans 15:13',
    text: 'May the God of hope fill you with all joy and peace in believing, so that by the power of the Holy Spirit you may abound in hope.',
  },
  {
    theme: 'Hope',
    reference: 'Lamentations 3:22-23',
    text: 'The steadfast love of the Lord never ceases; His mercies never come to an end; they are new every morning.',
  },
  {
    theme: 'Hope',
    reference: 'Hebrews 11:1',
    text: 'Now faith is the assurance of things hoped for, the conviction of things not seen.',
  },
  {
    theme: 'Hope',
    reference: 'Psalm 42:11',
    text: 'Why are you cast down, O my soul, and why are you in turmoil within me? Hope in God; for I shall again praise Him.',
  },

  // Love
  {
    theme: 'Love',
    reference: '1 Corinthians 13:4-5',
    text: 'Love is patient and kind; love does not envy or boast; it is not arrogant or rude.',
  },
  {
    theme: 'Love',
    reference: '1 John 4:19',
    text: 'We love because He first loved us.',
  },
  {
    theme: 'Love',
    reference: 'John 13:34',
    text: 'A new commandment I give to you, that you love one another: just as I have loved you, you also are to love one another.',
  },
  {
    theme: 'Love',
    reference: 'Colossians 3:14',
    text: 'And above all these put on love, which binds everything together in perfect harmony.',
  },
  {
    theme: 'Love',
    reference: '1 Corinthians 16:14',
    text: 'Let all that you do be done in love.',
  },

  // Forgiveness
  {
    theme: 'Forgiveness',
    reference: 'Ephesians 4:32',
    text: 'Be kind to one another, tenderhearted, forgiving one another, as God in Christ forgave you.',
  },
  {
    theme: 'Forgiveness',
    reference: '1 John 1:9',
    text: 'If we confess our sins, He is faithful and just to forgive us our sins and to cleanse us from all unrighteousness.',
  },
  {
    theme: 'Forgiveness',
    reference: 'Colossians 3:13',
    text: 'Bearing with one another and forgiving each other; as the Lord has forgiven you, so you also must forgive.',
  },
  {
    theme: 'Forgiveness',
    reference: 'Psalm 103:12',
    text: 'As far as the east is from the west, so far does He remove our transgressions from us.',
  },
  {
    theme: 'Forgiveness',
    reference: 'Micah 7:18',
    text: 'Who is a God like You, pardoning iniquity and passing over transgression? He does not retain His anger forever, because He delights in steadfast love.',
  },

  // Strength
  {
    theme: 'Strength',
    reference: 'Philippians 4:13',
    text: 'I can do all things through Him who strengthens me.',
  },
  {
    theme: 'Strength',
    reference: 'Isaiah 40:31',
    text: 'But they who wait for the Lord shall renew their strength; they shall mount up with wings like eagles.',
  },
  {
    theme: 'Strength',
    reference: 'Joshua 1:9',
    text: 'Be strong and courageous. Do not be frightened, and do not be dismayed, for the Lord your God is with you wherever you go.',
  },
  {
    theme: 'Strength',
    reference: 'Isaiah 41:10',
    text: 'Fear not, for I am with you; be not dismayed, for I am your God; I will strengthen you, I will help you.',
  },
  {
    theme: 'Strength',
    reference: '2 Timothy 1:7',
    text: 'For God gave us a spirit not of fear but of power and love and self-control.',
  },

  // Joy
  {
    theme: 'Joy',
    reference: 'Nehemiah 8:10',
    text: 'Do not be grieved, for the joy of the Lord is your strength.',
  },
  {
    theme: 'Joy',
    reference: 'Psalm 118:24',
    text: 'This is the day that the Lord has made; let us rejoice and be glad in it.',
  },
  {
    theme: 'Joy',
    reference: 'Philippians 4:4',
    text: 'Rejoice in the Lord always; again I will say, rejoice.',
  },
  {
    theme: 'Joy',
    reference: 'Psalm 16:11',
    text: 'You make known to me the path of life; in Your presence there is fullness of joy.',
  },
  {
    theme: 'Joy',
    reference: 'John 15:11',
    text: 'These things I have spoken to you, that My joy may be in you, and that your joy may be full.',
  },

  // Counsel and Wisdom
  {
    theme: 'Counsel and Wisdom',
    reference: 'Proverbs 3:5-6',
    text: 'Trust in the Lord with all your heart, and do not lean on your own understanding. In all your ways acknowledge Him, and He will make straight your paths.',
  },
  {
    theme: 'Counsel and Wisdom',
    reference: 'James 1:5',
    text: 'If any of you lacks wisdom, let him ask God, who gives generously to all without reproach, and it will be given him.',
  },
  {
    theme: 'Counsel and Wisdom',
    reference: 'Proverbs 16:3',
    text: 'Commit your work to the Lord, and your plans will be established.',
  },
  {
    theme: 'Counsel and Wisdom',
    reference: 'Psalm 32:8',
    text: 'I will instruct you and teach you in the way you should go; I will counsel you with My eye upon you.',
  },
  {
    theme: 'Counsel and Wisdom',
    reference: 'Proverbs 11:14',
    text: 'Where there is no guidance, a people falls, but in an abundance of counselors there is safety.',
  },
];

// Session-level Fisher-Yates shuffle bag so verses do not repeat until all 30 are shown
let verseShuffleBag: number[] = [];
let lastDrawnVerseIdx: number = -1;

export function drawRandomBibleVerse(): BibleVerseEntry {
  if (verseShuffleBag.length === 0) {
    const indices = BIBLE_VERSES.map((_, idx) => idx);
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = indices[i];
      indices[i] = indices[j];
      indices[j] = tmp;
    }
    // Avoid immediate back-to-back repeat across bag refill boundary
    if (indices.length > 1 && indices[indices.length - 1] === lastDrawnVerseIdx) {
      const tmp = indices[0];
      indices[0] = indices[indices.length - 1];
      indices[indices.length - 1] = tmp;
    }
    verseShuffleBag = indices;
  }

  const nextIdx = verseShuffleBag.pop() ?? 0;
  lastDrawnVerseIdx = nextIdx;
  return BIBLE_VERSES[nextIdx];
}
