/* ====================================================================
 * MMU.js  —  Memory Management Unit for the Game Boy DMG (LR35902)
 * ====================================================================
 *
 *  WHAT IS THIS FILE?  (talking to a 3-year-old version)
 *  ----------------
 *  Imagine the Game Boy is a big toy house. Every time the little brain
 *  inside (the CPU, in Z80.js) wants to know "what number is on this
 *  piece of paper?" it asks the MMU.
 *
 *  The MMU is like a teacher with a big address book. The address book
 *  says: "Address 5 means the kitchen, address 17 means the bedroom,
 *  address 200 means the front garden..." Whenever the brain asks for
 *  a piece of paper, the MMU runs to the right room, finds the piece
 *  of paper, and hands it back.
 *
 *  When the brain wants to PUT a number on a piece of paper, the MMU
 *  runs to the right room and writes it down.
 *
 *  Some rooms are locked (you can't write there), some rooms are very
 *  small (only a few pieces of paper) and some rooms are huge. The MMU
 *  knows all of this.
 *
 *  ----------------------------------------------------
 *  THE GAME BOY MEMORY MAP  (LH-35902's address book)
 *  ----------------------------------------------------
 *  The Game Boy knows 65,536 addresses, from 0x0000 to 0xFFFF.
 *  Think of them as 65,536 little cubbyholes, each one holding ONE
 *  piece of paper with a number 0..255 on it.
 *
 *      Address range   What lives there                 Nickname
 *      -------------   ------------------------------   --------------------
 *      0x0000-0x3FFF   The game cartridge's first       "The Toybox"
 *                       16 KB. Always visible. The       (ROM Bank 0)
 *                       game's start button and
 *                       startup code live here.
 *
 *      0x4000-0x7FFF   Another 16 KB from the game      "The Magic
 *                       cartridge, but we can SWAP it    Bookcase"
 *                       with a different 16 KB whenever  (ROM Bank N)
 *                       the cart wants to!               (N>=1)
 *
 *      0x8000-0x9FFF   8 KB the picture-making machine  "The Drawing
 *                       (PPU) uses to draw the game.     Easel" (VRAM)
 *
 *      0xA000-0xBFFF   Save-game memory ON the cart.    "The Hidden
 *                       Only games that came with a      Drawer"
 *                       battery for saving have this.   (Cart RAM)
 *
 *      0xC000-0xCFFF   4 KB of fast CPU working         "The Big
 *                       memory (variables, stack).        Cupboard"
 *                                                          (WRAM 0)
 *
 *      0xD000-0xDFFF   Another 4 KB of working memory.  "The Small
 *                       On the original Game Boy this    Cupboard"
 *                       is a copy of the Big Cupboard.   (WRAM 1)
 *
 *      0xE000-0xFDFF   "Echo" — a copy of the Big &     "The Funhouse
 *                       Small Cupboards for backwards     Mirror"
 *                       compatibility with old games.     (Echo RAM)
 *
 *      0xFE00-0xFE9F   A list of 40 little moving       "The Picture
 *                       pictures (sprites). Each one      Frame"
 *                       has an x,y and a picture number.  (OAM)
 *
 *      0xFEA0-0xFEFF   Empty wall. Reads always get     "The Painted
 *                       0xFF. Don't write here!           Wall"
 *
 *      0xFF00-0xFF7F   128 small switches and dials.    "The Remote
 *                       Things like "draw the screen      Control"
 *                       now" and "is the player            (I/O
 *                       pressing A?" live here.            Registers)
 *
 *      0xFF80-0xFFFE   127 very fast bytes reserved     "The Secret
 *                       for game code that happens        Drawer"
 *                       during an interrupt (alarm).       (HRAM)
 *
 *      0xFFFF          The "Interrupt Enable" register.  "The Big Red
 *                       It tells the CPU which alarms      Button"
 *                       to pay attention to.              (IE)
 *
 *  ----------------------------------------------------
 *  CARTRIDGE TYPES  ("What kind of toybox is this game?")
 *  ----------------------------------------------------
 *  The cartridge writes a "secret code" at address 0x147 to tell us
 *  which kind it is. The codes mean:
 *
 *      Code   Type                        Meaning
 *      ----   ---------                   ----------------------------------
 *      0x00   ROM_ONLY                    Plain cart, no bank switching.
 *      0x01   MBC1                        The "bank switcher" chip.
 *      0x02   MBC1+RAM                    MBC1 plus save RAM.
 *      0x03   MBC1+RAM+BATTERY            MBC1 with saves that survive
 *                                          turning off the Game Boy.
 *      0x05   MBC2                        Simpler bank switcher.
 *      0x06   MBC2+BATTERY                MBC2 with battery saves.
 *      0x08   ROM+RAM                     No banking, but with RAM.
 *      0x09   ROM+RAM+BATTERY             ...with battery.
 *      0x0F   MBC3+TIMER+BATTERY          Real-time clock + battery.
 *      0x10   MBC3+T+RAM+BATTERY          ...plus save RAM.
 *      0x11   MBC3                        Just bank switching.
 *      0x12   MBC3+RAM                    ...with save RAM.
 *      0x13   MBC3+RAM+BATTERY            ...with battery saves.
 *      0x19   MBC5                        Newer bank switcher (huge ROMs).
 *      0x1A   MBC5+RAM                    ...with save RAM.
 *      0x1B   MBC5+RAM+BATTERY            Pokemon games' hardware.
 *      0x1C   MBC5+RUMBLE                 With a vibrating cart.
 *      0x1D   MBC5+RUMBLE+RAM             ...
 *      0x1E   MBC5+RUMBLE+RAM+BATTERY    ...
 *      0x20   MBC6                        (rare)
 *      0x22   MBC7                        (rare, with motion sensor)
 *      0xFC   POCKET_CAMERA               (one weird accessory game)
 *      0xFD   BANDAI_TAMA5                (Tamagotchi-style accessory)
 *      0xFE   HuC3                        (third-party mapper)
 *      0xFF   HuC1+RAM+BATTERY            (third-party mapper)
 *
 *  ----------------------------------------------------
 *  HOW BANK SWITCHING WORKS  (the magic bookcase)
 *  ----------------------------------------------------
 *  If a game is bigger than 32 KB, the cart has extra pages of memory
 *  sitting in a stack. The brain can ask the cart to bring a
 *  different page in front of the window (address 0x4000 onwards).
 *  It does that by writing a number to addresses 0x0000-0x7FFF.
 *
 *      Write address    What it means                       (MBC1)
 *      --------------   ---------------------------------   ----------
 *      0x0000-0x1FFF    "Open the hidden drawer (RAM)."      0x0A
 *                       Writing anything else LOCKS it so
 *                       accidental writes are blocked.
 *
 *      0x2000-0x3FFF    "Bring shelf #N to the window."      N (5 bits)
 *                       N=0 is auto corrected to 1 so we
 *                       always see something.
 *
 *      0x4000-0x5FFF    "Bring drawer #N to the Hidden       N (2 bits)
 *                       Drawer OR shift the upper bits of
 *                       the shelf number."  (depends on mode)
 *
 *      0x6000-0x7FFF    "Pick the storage mode."             0 or 1.
 *
 *  Different mappers (MBC3 / MBC5) use slightly different bit
 *  widths — see `_selectROMBank()` and `_selectRAMBank()` below.
 *
 * ====================================================================
 */

const MMU = {

    /* ====================================================================
     *  THE BACKING STORAGE
     *  -------------------
     *  Each region of the address book has its own little piece of paper
     *  pile of the right size. They are the *real* source of truth.
     *
     *  `memory` is a 64 KB "convenience photon-tape" — a flat cache that
     *  shadows everything we just listed. Z80.js used to read
     *  `memory[addr]` directly; we keep that working by also writing
     *  through to `memory` whenever we modify a region.
     * ================================================================= */
    memory:    new Uint8Array(0x10000),     // 64 KB flat mirror (kept in sync)
    rom:       null,                        // the full ROM file in bytes
    vram:      new Uint8Array(0x2000),      // "Drawing Easel" — 8 KB video RAM
    wram:      new Uint8Array(0x2000),      // "Cupboards"  — 8 KB CPU work RAM
    cram:      new Uint8Array(0x2000),      // "Hidden Drawer" — external cart RAM (grown later if needed)
    oam:       new Uint8Array(0xA0),        // "Picture Frame" — 160 B sprite table
    io:        new Uint8Array(0x80),        // "Remote Control" — 128 I/O registers (FF00..FF7F)
    hram:      new Uint8Array(0x7F),        // "Secret Drawer" — 127 B (FF80..FFFE)
    ie:        0,                           // "Big Red Button" — interrupt enable (FFFF)

    /* ====================================================================
     *  BANKING STATE
     *  -------------
     *  These remember which shelf and which drawer is currently
     *  visible through the magic bookcase.
     * ================================================================= */
    romBank:    1,        // 16 KB shelf currently at 0x4000-0x7FFF (never 0)
    ramBank:    0,        // 8 KB drawer currently at 0xA000-0xBFFF
    ramEnabled: false,    // Hidden drawer lock (RAM gating register)
    mbc1Mode:   0,        // 0 = simple, 1 = advanced (banking bits spread differently)
    romBanks:   2,        // total shelves available in this cartridge
    ramBanks:   0,        // total drawers available in this cartridge

    /* ====================================================================
     *  CARTRIDGE METADATA  (we read this from the game file's "front page")
     * ================================================================= */
    title:          '',          // e.g. "TETRIS" or "POKEMON RED"
    cartridgeType:  'ROM_ONLY',  // string we figured out from the code
    cartridgeCode:  0,           // raw byte at 0x147
    hasRam:         false,
    hasBattery:     false,
    hasRumble:      false,
    hasTimer:       false,
    romSizeCode:    0,
    ramSizeCode:    0,

    /* ====================================================================
     *  loadROM(bytes)
     *  --------------
     *  "Put a new Game Pak into the console."
     *  `bytes` is a Uint8Array containing the .gb file. We:
     *    1. Store it in `this.rom`.
     *    2. Read the header bytes 0x100-0x14F (the "front page" of the cart)
     *       to figure out its type and size.
     *    3. Re-roll the magic bookcase so the right shelf is in front
     *       of the window.
     * ================================================================= */
    loadROM(bytes) {
        this.rom = bytes;
        this.romBanks = Math.max(2, bytes.length / 0x4000);
        this._parseHeader();
        // Reset the page-the-window-shows controls so banking registers from
        // a previous cart don't leak across game loads.
        this.romBank     = 1;
        this.ramBank     = 0;
        this.ramEnabled  = false;
        this.mbc1Mode    = 0;
        this._mapROM();
        // The cart may have 0 / 8 / 32 KB of RAM. Re-allocate the right size.
        this.cram = new Uint8Array(Math.max(0x2000, this.ramBanks * 0x2000));
    },

    /* _parseHeader() — read the "front page" of the game pak.
     * Lives at offsets 0x100-0x14F. Most fields are described above. */
    _parseHeader() {
        // ----- 0x134..0x143: Title -----------------------------------------
        // Early games use ALL of those bytes for their name; later games
        // cut it short when bytes start being zero.
        let t = '';
        for (let i = 0x134; i <= 0x143; i++) {
            const c = this.rom[i];
            if (c === 0) break;
            // Only keep printable ASCII — control characters are excluded.
            if (c >= 0x20 && c <= 0x7E) t += String.fromCharCode(c);
        }
        this.title = t;

        // ----- 0x147: Cartridge type code ----------------------------------
        const typeByte = this.rom[0x147];
        const TYPES = {
            0x00: 'ROM_ONLY',
            0x01: 'MBC1',     0x02: 'MBC1+RAM',     0x03: 'MBC1+RAM+BATTERY',
            0x05: 'MBC2',     0x06: 'MBC2+BATTERY',
            0x08: 'ROM+RAM',  0x09: 'ROM+RAM+BATTERY',
            0x0F: 'MBC3+TIMER+BATTERY', 0x10: 'MBC3+TIMER+RAM+BATTERY',
            0x11: 'MBC3',     0x12: 'MBC3+RAM',  0x13: 'MBC3+RAM+BATTERY',
            0x19: 'MBC5',     0x1A: 'MBC5+RAM', 0x1B: 'MBC5+RAM+BATTERY',
            0x1C: 'MBC5+RUMBLE', 0x1D: 'MBC5+RUMBLE+RAM', 0x1E: 'MBC5+RUMBLE+RAM+BATTERY',
            0x20: 'MBC6',     0x22: 'MBC7',
            0xFC: 'POCKET_CAMERA',
            0xFD: 'BANDAI_TAMA5',
            0xFE: 'HuC3',
            0xFF: 'HuC1+RAM+BATTERY',
        };
        this.cartridgeCode = typeByte;
        this.cartridgeType = TYPES[typeByte] || ('UNKNOWN(0x' + typeByte.toString(16).padStart(2, '0') + ')');

        // Convenience flags — used by `rb`/`wb` to know when the hidden
        // drawer even exists, and when to bother saving its bytes.
        this.hasRam     = /RAM|MBC2/.test(this.cartridgeType);
        this.hasBattery = /BATTERY/.test(this.cartridgeType);
        this.hasRumble  = /RUMBLE/.test(this.cartridgeType);
        this.hasTimer   = /TIMER/.test(this.cartridgeType);

        // ----- 0x148: ROM size code ---------------------------------------
        // 0 = 32 KB (2 banks), 1 = 64 KB, ..., 8 = 8 MB (512 banks).
        // Power-of-two table.
        this.romSizeCode = this.rom[0x148];
        const ROM_TABLE  = [2, 4, 8, 16, 32, 64, 128, 256, 512];
        this.romBanks    = ROM_TABLE[this.romSizeCode] || 2;

        // ----- 0x149: RAM size code ---------------------------------------
        // 0=none, 1=2KB, 2=8KB, 3=32KB (4 banks of 8KB), 4=128KB (16 banks)
        this.ramSizeCode = this.rom[0x149];
        const RAM_TABLE  = [0, 1, 1, 4, 16];
        this.ramBanks    = RAM_TABLE[this.ramSizeCode] || 0;
    },

    /* _mapROM()
     * --------
     *   "Roll the bookcase so the right shelf is in front of the window."
     *   Copies 32 KB of bytes from `this.rom` into `this.memory`:
     *       - bank 0  -> 0x0000..0x3FFF   (always)
     *       - bank N  -> 0x4000..0x7FFF   (whatever this.romBank is)
     *
     *   We use `this.memory` so the rest of the project (and our tests)
     *   can keep reading from the flat mirror at the same speed as before.
     */
    _mapROM() {
        if (!this.rom) return;

        // Bank 0 (Toybox) — never changes while the game is running.
        for (let i = 0; i < 0x4000; i++) {
            this.memory[i] = this.rom[i % this.rom.length];
        }

        // Bank N — the magic bookcase. If the game asks for bank 0 here,
        // we silently bump to bank 1 so the window never goes blank.
        let bank = this.romBank || 1;
        bank %= this.romBanks;
        const base = bank * 0x4000;
        for (let i = 0; i < 0x4000; i++) {
            this.memory[0x4000 + i] = this.rom[(base + i) % this.rom.length];
        }
    },

    /* ====================================================================
     *  rb(addr)
     *  --------
     *  "Hey, teacher! What number is on the paper at address `addr`?"
     *  Returns a single byte (0..255).
     * ================================================================= */
    rb(addr) {
        addr = addr & 0xFFFF;

        if (addr < 0x8000) {
            // ROM — addresses 0x0000..0x7FFF are in our mirror.
            return this.memory[addr];
        }

        if (addr < 0xA000) {
            // VRAM (Drawing Easel). On real hardware the PPU owns this
            // and may return 0xFF during certain drawing modes; until
            // the PPU is implemented we just return the vram array.
            return this.vram[addr - 0x8000];
        }

        if (addr < 0xC000) {
            // Cartridge external RAM (Hidden Drawer).
            // If the cart doesn't have RAM, reads return 0xFF (locked).
            if (!this.hasRam) return 0xFF;
            const idx = (this.ramBank * 0x2000) + (addr - 0xA000);
            if (idx < this.cram.length) return this.cram[idx];
            return 0xFF;
        }

        if (addr < 0xE000) {
            // WRAM (Big & Small Cupboards). Just look in our 8 KB array.
            return this.wram[addr - 0xC000];
        }

        if (addr < 0xFE00) {
            // Echo RAM — a mirror of 0xC000..0xDDFF. Same bytes, lower.
            return this.wram[addr - 0xE000];
        }

        if (addr < 0xFEA0) {
            // OAM (Picture Frame) — sprite list.
            return this.oam[addr - 0xFE00];
        }

        if (addr < 0xFF00) {
            // Painted Wall — empty; reads always return 0xFF.
            return 0xFF;
        }

        if (addr < 0xFF80) {
            // I/O — Remote Control dials and switches.
            return this.io[addr - 0xFF00];
        }

        if (addr < 0xFFFF) {
            // HRAM — Secret Drawer (127 bytes).
            return this.hram[addr - 0xFF80];
        }

        // Address 0xFFFF — The Big Red Button (Interrupt Enable).
        return this.ie;
    },

    /* rw(addr) — read two bytes as a 16-bit little-endian word.
     * "Hey, teacher! Read me a *big* number (two bytes glued together)."
     */
    rw(addr) {
        addr = addr & 0xFFFF;
        const lo = this.rb(addr);
        const hi = this.rb((addr + 1) & 0xFFFF);
        return (hi << 8) | lo;
    },

    /* ====================================================================
     *  wb(addr, val)
     *  -------------
     *  "Hey, teacher! Please write number `val` onto the paper at `addr`."
     * ================================================================= */
    wb(addr, val) {
        addr = addr & 0xFFFF;
        val  = val  & 0xFF;

        /* ---------- CARTRIDGE BANKING REGISTERS -------------------
         * MBC cartridges watch for writes to 0x0000..0x7FFF and treat
         * them as commands: "open the drawer", "switch the shelf", etc. */
        if (addr < 0x2000) {
            // RAM Enable register. Only "0x0A" unlocks the drawer.
            // Any other value locks it (writes are dropped, reads = 0xFF).
            this.ramEnabled = (val & 0x0F) === 0x0A;
            return;
        }
        if (addr < 0x4000) {
            // ROM Bank Number register (low bits). Maps a different
            // 16 KB page into the Bookcase window at 0x4000.
            this._selectROMBank(val);
            return;
        }
        if (addr < 0x6000) {
            // RAM Bank Number OR upper bits of ROM bank (mode dependent).
            this._selectRAMBank(val);
            return;
        }
        if (addr < 0x8000) {
            // Mode select (MBC1 only). 0 = simple, 1 = advanced. We
            // remap so the upper-bits interpretation matches.
            this.mbc1Mode = val & 0x01;
            this._mapROM();
            return;
        }

        /* ---------- VRAM ----------------------------------------
         * "Drawing Easel." Until the PPU lives here we just stash
         * bytes; later we can wire them to tile/sprite renderers. */
        if (addr < 0xA000) {
            this.vram[addr - 0x8000] = val;
            this.memory[addr] = val;          // keep flat mirror in sync
            return;
        }

        /* ---------- Cartridge external RAM --------------------- */
        if (addr < 0xC000) {
            if (this.hasRam && this.ramEnabled) {
                const idx = (this.ramBank * 0x2000) + (addr - 0xA000);
                if (idx < this.cram.length) this.cram[idx] = val;
            }
            return;
        }

        /* ---------- WRAM (working RAM) -------------------------
         * The CPU's cupboards. We update the dedicated array AND
         * the flat mirror (used by echo RAM). */
        if (addr < 0xE000) {
            const idx = addr - 0xC000;
            this.wram[idx] = val;
            this.memory[addr]       = val;
            this.memory[addr + 0x2000] = val;   // 0xC/D mirror -> 0xE/F
            return;
        }

        /* ---------- Echo RAM ----------------------------------
         * Writes here secretly go to the cupboard below. Same as
         * reading — a copy-cat that pretends to be its own room. */
        if (addr < 0xFE00) {
            const realIdx = addr - 0xE000;          // index into wram
            this.wram[realIdx] = val;
            this.memory[addr] = val;                // echo slot
            this.memory[addr - 0x2000] = val;       // real cupboard slot
            return;
        }

        /* ---------- OAM (sprite table) ------------------------ */
        if (addr < 0xFEA0) {
            this.oam[addr - 0xFE00] = val;
            this.memory[addr] = val;
            return;
        }

        /* ---------- 0xFEA0-0xFEFF: forbidden ------------------ */
        if (addr < 0xFF00) {
            // Real hardware ignores writes here. We do too.
            return;
        }

        /* ---------- I/O Regs (Remote Control) ----------------- */
        if (addr < 0xFF80) {
            this.io[addr - 0xFF00] = val;
            this.memory[addr]      = val;
            // Future: trigger side effects in joypad / timer / sound /
            // PPU modules here.
            return;
        }

        /* ---------- HRAM -------------------------------------- */
        if (addr < 0xFFFF) {
            this.hram[addr - 0xFF80] = val;
            this.memory[addr] = val;
            return;
        }

        /* ---------- 0xFFFF — Interrupt Enable ----------------- */
        this.ie = val;
        this.memory[addr] = val;
    },

    /* ww(addr, val) — write a 16-bit little-endian word.
     * "Please put this 2-byte number on the shelves, little end first." */
    ww(addr, val) {
        addr = addr & 0xFFFF;
        val  = val  & 0xFFFF;
        this.wb(addr,     val & 0xFF);
        this.wb(addr + 1, (val >> 8) & 0xFF);
    },

    /* ====================================================================
     *  BANK-SWITCHING HELPERS  — small lie detectors for the cart chips:
     *  each flavour_of_chip uses a slightly different bit width.
     * ================================================================= */

    /* "Bring shelf #v to the window." */
    _selectROMBank(v) {
        const t = this.cartridgeType;
        if (/MBC5/.test(t)) {
            // MBC5: low 8 bits of v go here; bit 8 would come from the
            // 0x3000-0x3FFF mirror (we don't split it for simplicity —
            // games that need bank >256 are rare on DMG emulation).
            let bank = v & 0xFF;
            this.romBank = (bank === 0) ? 1 : bank;
        } else if (/MBC3/.test(t)) {
            const bank = v & 0x7F;
            this.romBank = (bank === 0) ? 1 : bank;
        } else if (/MBC2/.test(t)) {
            // Only the lower 4 bits matter on MBC2.
            this.romBank = (v & 0x0F) || 1;
        } else if (/MBC1/.test(t)) {
            let bank = v & 0x1F;
            this.romBank = (bank === 0) ? 1 : bank;
        } else {
            // ROM_ONLY / ROM+RAM — no banking; ignore the write.
        }
        this._mapROM();
    },

    /* "Bring drawer #v to the Hidden Drawer window."
     * Note: MBC1 also uses these bits as the upper bits of the ROM bank,
     * depending on the cart's size and the current mbc1Mode. */
    _selectRAMBank(v) {
        const t = this.cartridgeType;
        if (/MBC5/.test(t)) {
            this.ramBank = v & 0x0F;
        } else if (/MBC3/.test(t)) {
            this.ramBank = v & 0x03;
            // High bits select RTC instead of RAM.
        } else if (/MBC1/.test(t)) {
            // On MBC1, the upper 2 bits of the ROM bank number sit here.
            // The actual maths get hairy depending on mode and ROM size;
            // we update the upper 2 bits and re-roll the bookcase.
            const upper = (v & 0x03) << 5;
            this.romBank = (this.romBank & 0x1F) | upper;
            this.ramBank = v & 0x03;
            this._mapROM();
        }
    },
};

/* ESM default export so the CPU can `import MMU from "../memory/MMU.js"`. */
export default MMU;
