/*
 * Z80.js — Game Boy CPU (Sharp LR35902) instruction executor.
 *
 * This module is a single plain object literal that holds all CPU state
 * and exposes one method per Game Boy instruction family plus a top-level
 * `exec()` that decodes + dispatches a single opcode and advances through
 * the timing accounts (_r.m / _r.t).
 *
 * Flag layout (matches the Sharp LR35902 F register, top 4 bits only):
 *      0x80 (FLAG_Z)  — Zero
 *      0x40 (FLAG_N)  — Subtract (BCD)
 *      0x20 (FLAG_H)  — Half-carry
 *      0x10 (FLAG_C)  — Carry
 *
 * Member registers (`_r`):
 *      8-bit : a b c d e h l f
 *      16-bit: pc sp
 *      timing counters for the *previous* instruction: m (machine cycles) and t (clock cycles)
 */

import MMU from "../memory/MMU.js";

/* ------------------------------------------------------------------ *
 *  Register / flag helpers
 * ------------------------------------------------------------------ */

const FLAG_Z = 0x80;
const FLAG_N = 0x40;
const FLAG_H = 0x20;
const FLAG_C = 0x10;

const Z80 = {
    _r: {
        a: 0, b: 0, c: 0, d: 0, e: 0, h: 0, l: 0, f: 0,
        pc: 0, sp: 0,
        /* timing counters for the *last* executed instruction */
        m: 0, t: 0,
        /* CPU state flags used by the CPU-control instructions */
        halt: 0,        // set by HALT / STOP
        ime: 0,         // interrupt master enable
        ime_pending: 0, // EI enables IME one instruction later
    },

    FLAG_Z, FLAG_N, FLAG_H, FLAG_C,

    /* Reserve the bottom 4 bits of F to zero (they are unused on the LR35902). */
    cleanFlags() {
        this._r.f &= 0xF0;
    },

    /* ------------------------------------------------------------------ *
     *  Register / pair accessors
     *  Index convention used everywhere below:
     *      r register: 0 B  1 C  2 D  3 E  4 H  5 L  6 (HL)  7 A
     *      rp pair:    0 BC 1 DE 2 HL 3 SP
     *      sp pair:    0 BC 1 DE 2 HL 3 AF
     * ------------------------------------------------------------------ */

    getReg(index) {
        switch (index) {
            case 0: return this._r.b;
            case 1: return this._r.c;
            case 2: return this._r.d;
            case 3: return this._r.e;
            case 4: return this._r.h;
            case 5: return this._r.l;
            case 6: return MMU.rb(this.getHL());
            case 7: return this._r.a;
        }
    },

    setReg(index, value) {
        switch (index) {
            case 0: this._r.b = value & 0xFF; break;
            case 1: this._r.c = value & 0xFF; break;
            case 2: this._r.d = value & 0xFF; break;
            case 3: this._r.e = value & 0xFF; break;
            case 4: this._r.h = value & 0xFF; break;
            case 5: this._r.l = value & 0xFF; break;
            case 6: MMU.wb(this.getHL(), value & 0xFF); break;
            case 7: this._r.a = value & 0xFF; break;
        }
    },

    getHL() {
        return ((this._r.h << 8) | this._r.l) & 0xFFFF;
    },

    setHL(value) {
        value &= 0xFFFF;
        this._r.h = (value >> 8) & 0xFF;
        this._r.l = value & 0xFF;
    },

    getPair(index) {
        switch (index) {
            case 0: return ((this._r.b << 8) | this._r.c) & 0xFFFF;   // BC
            case 1: return ((this._r.d << 8) | this._r.e) & 0xFFFF;   // DE
            case 2: return this.getHL();                              // HL
            case 3: return this._r.sp & 0xFFFF;                       // SP
        }
    },

    setPair(index, value) {
        value &= 0xFFFF;
        switch (index) {
            case 0: this._r.b = (value >> 8) & 0xFF; this._r.c = value & 0xFF; break; // BC
            case 1: this._r.d = (value >> 8) & 0xFF; this._r.e = value & 0xFF; break; // DE
            case 2: this.setHL(value);                                                  // HL
            case 3: this._r.sp = value;                                                 // SP
        }
    },

    getStackPair(index) {
        switch (index) {
            case 0: return ((this._r.b << 8) | this._r.c) & 0xFFFF;               // BC
            case 1: return ((this._r.d << 8) | this._r.e) & 0xFFFF;               // DE
            case 2: return this.getHL();                                          // HL
            case 3: return ((this._r.a << 8) | (this._r.f & 0xF0)) & 0xFFFF;      // AF
        }
    },

    setStackPair(index, value) {
        value &= 0xFFFF;
        switch (index) {
            case 0: this._r.b = (value >> 8) & 0xFF; this._r.c = value & 0xFF; break; // BC
            case 1: this._r.d = (value >> 8) & 0xFF; this._r.e = value & 0xFF; break; // DE
            case 2: this.setHL(value);                                                  // HL
            case 3: this._r.a = (value >> 8) & 0xFF; this._r.f = value & 0xF0; break;   // AF (force bottom 4 bits of F = 0)
        }
    },

    /* ------------------------------------------------------------------ *
     *  ALU primitives
     * ------------------------------------------------------------------ */

    add8(a, b, carry = 0) {
        const result = (a & 0xFF) + (b & 0xFF) + carry;
        let flags = 0;
        if ((result & 0xFF) === 0)               flags |= FLAG_Z;
        if (((a & 0x0F) + (b & 0x0F) + carry) > 0x0F) flags |= FLAG_H;
        if (result > 0xFF)                       flags |= FLAG_C;
        return { value: result & 0xFF, flags };
    },

    sub8(a, b, carry = 0) {
        const result = (a & 0xFF) - (b & 0xFF) - carry;
        let flags = FLAG_N;
        if ((result & 0xFF) === 0)                       flags |= FLAG_Z;
        if ((a & 0x0F) < ((b & 0x0F) + carry))            flags |= FLAG_H;
        if (result < 0)                                  flags |= FLAG_C;
        return { value: result & 0xFF, flags };
    },

    and8(a, b) {
        const v = a & b;
        let flags = FLAG_H;
        if (v === 0) flags |= FLAG_Z;
        return { value: v, flags };
    },

    or8(a, b) {
        const v = a | b;
        let flags = 0;
        if (v === 0) flags |= FLAG_Z;
        return { value: v, flags };
    },

    xor8(a, b) {
        const v = a ^ b;
        let flags = 0;
        if (v === 0) flags |= FLAG_Z;
        return { value: v, flags };
    },

    /* ------------------------------------------------------------------ *
     *  Family   #1  LD r,r     [40–7F]   (also 0x76 = HALT, handled separately)
     * ------------------------------------------------------------------ */

    LD_Reg_Reg(dest, source) {
        const value = this.getReg(source);
        this.setReg(dest, value);
        this._r.m = (dest === 6 || source === 6) ? 2 : 1;
        this._r.t = (dest === 6 || source === 6) ? 8 : 4;
    },

    LD_Imm(dest) {
        const value = MMU.rb(this._r.pc);
        this._r.pc++;
        this.setReg(dest, value);
        this._r.m = dest === 6 ? 3 : 2;
        this._r.t = dest === 6 ? 12 : 8;
    },

    /* Family  #3  LD rr,nn */
    LD_Pair_Imm(pair) {
        const value = MMU.rw(this._r.pc);
        this._r.pc = (this._r.pc + 2) & 0xFFFF;
        this.setPair(pair, value);
        this._r.m = 3;
        this._r.t = 12;
    },

    /* Family  #4  LD (HL),n         (encoded as 0x36)            */
    LD_AtHL_Imm() {
        const value = MMU.rb(this._r.pc);
        this._r.pc++;
        MMU.wb(this.getHL(), value);
        this._r.m = 3;
        this._r.t = 12;
    },

    /* Family  #5  LD A,(BC/DE) — opcodes 0x02 = LD(BC,A), 0x0A = LD A,(BC),
     *                                          0x12 = LD (DE),A , 0x1A = LD A,(DE)
     * ------------------------------------------------------------------ */
    LD_A_FromPair(pair) {
        this._r.a = MMU.rb(this.getPair(pair));
        this._r.m = 2;
        this._r.t = 8;
    },

    LD_Pair_ToA(pair) {
        MMU.wb(this.getPair(pair), this._r.a);
        this._r.m = 2;
        this._r.t = 8;
    },

    /* Family  #7  LD A,(nn)   opcode FA */
    LD_A_FromImmAddr() {
        const addr = MMU.rw(this._r.pc);
        this._r.pc = (this._r.pc + 2) & 0xFFFF;
        this._r.a = MMU.rb(addr);
        this._r.m = 4;
        this._r.t = 16;
    },

    /* Family  #8  LD (nn),A   opcode EA */
    LD_ImmAddr_ToA() {
        const addr = MMU.rw(this._r.pc);
        this._r.pc = (this._r.pc + 2) & 0xFFFF;
        MMU.wb(addr, this._r.a);
        this._r.m = 4;
        this._r.t = 16;
    },

    /* Family  #9  LD A,(0xFF00+C) and LD (0xFF00+C),A — opcodes F2 and E2 */
    LD_A_FromHighC() {
        this._r.a = MMU.rb(0xFF00 + this._r.c);
        this._r.m = 2;
        this._r.t = 8;
    },

    LD_HighC_FromA() {
        MMU.wb(0xFF00 + this._r.c, this._r.a);
        this._r.m = 2;
        this._r.t = 8;
    },

    /* Family  #10  LD A,(HL±) / LD (HL±),A */
    LD_A_FromHLInc() {
        const hl = this.getHL();
        this._r.a = MMU.rb(hl);
        this.setHL((hl + 1) & 0xFFFF);
        this._r.m = 2;
        this._r.t = 8;
    },

    LD_A_FromHLDec() {
        const hl = this.getHL();
        this._r.a = MMU.rb(hl);
        this.setHL((hl - 1) & 0xFFFF);
        this._r.m = 2;
        this._r.t = 8;
    },

    LD_HLInc_FromA() {
        const hl = this.getHL();
        MMU.wb(hl, this._r.a);
        this.setHL((hl + 1) & 0xFFFF);
        this._r.m = 2;
        this._r.t = 8;
    },

    LD_HLDec_FromA() {
        const hl = this.getHL();
        MMU.wb(hl, this._r.a);
        this.setHL((hl - 1) & 0xFFFF);
        this._r.m = 2;
        this._r.t = 8;
    },

    /* Family  #11  LD HL,SP+e8 — opcode F8 */
    LD_HL_SP_Imm() {
        const e8 = MMU.rb(this._r.pc);
        this._r.pc++;
        const signed = (e8 & 0x80) ? e8 - 0x100 : e8;
        const sp = this._r.sp;
        const result = (sp + signed) & 0xFFFF;

        let flags = 0;
        if (((sp & 0x0F) + (e8 & 0x0F)) > 0x0F) flags |= FLAG_H;
        if (((sp & 0xFF) + e8) > 0xFF)         flags |= FLAG_C;
        this.setHL(result);
        this._r.m = 3;
        this._r.t = 12;
    },

    /* Family  #12  LD SP,HL — opcode F9 */
    LD_SP_FromHL() {
        this._r.sp = this.getHL();
        this._r.m = 2;
        this._r.t = 8;
    },

    /* Family  #13  PUSH BC/DE/HL/AF — opcodes C5/D5/E5/F5 */
    PUSH(pairIndex) {
        const value = this.getStackPair(pairIndex);
        this._r.sp = (this._r.sp - 1) & 0xFFFF;
        MMU.wb(this._r.sp, (value >> 8) & 0xFF);
        this._r.sp = (this._r.sp - 1) & 0xFFFF;
        MMU.wb(this._r.sp, value & 0xFF);
        this._r.m = 4;
        this._r.t = 16;
    },

    /* Family  #14  POP BC/DE/HL/AF — opcodes C1/D1/E1/F1 */
    POP(pairIndex) {
        const lo = MMU.rb(this._r.sp);
        this._r.sp = (this._r.sp + 1) & 0xFFFF;
        const hi = MMU.rb(this._r.sp);
        this._r.sp = (this._r.sp + 1) & 0xFFFF;
        this.setStackPair(pairIndex, (hi << 8) | lo);
        this._r.m = 3;
        this._r.t = 12;
    },

    /* ------------------------------------------------------------------ *
     *  ADD / ADC / SUB / SBC
     * ------------------------------------------------------------------ */

    /* Family #15 + #16  ADD A,r        [80..87]      ADD A,n        [C6] */
    ADD_A_Reg(src) {
        const r = this.add8(this._r.a, this.getReg(src), 0);
        this._r.a = r.value;
        this._r.f = r.flags;
        this._r.m = src === 6 ? 2 : 1;
        this._r.t = src === 6 ? 8 : 4;
    },

    ADD_A_Imm() {
        const v = MMU.rb(this._r.pc); this._r.pc++;
        const r = this.add8(this._r.a, v, 0);
        this._r.a = r.value;
        this._r.f = r.flags;
        this._r.m = 2;
        this._r.t = 8;
    },

    /* Family #17  ADC A,r/n — opcodes 88..8F and CE */
    ADC_A_Reg(src) {
        const carry = (this._r.f & FLAG_C) ? 1 : 0;
        const r = this.add8(this._r.a, this.getReg(src), carry);
        this._r.a = r.value;
        this._r.f = r.flags;
        this._r.m = src === 6 ? 2 : 1;
        this._r.t = src === 6 ? 8 : 4;
    },

    ADC_A_Imm() {
        const v = MMU.rb(this._r.pc); this._r.pc++;
        const carry = (this._r.f & FLAG_C) ? 1 : 0;
        const r = this.add8(this._r.a, v, carry);
        this._r.a = r.value;
        this._r.f = r.flags;
        this._r.m = 2;
        this._r.t = 8;
    },

    /* Family #18  SUB r/n — opcodes 90..97 and D6 */
    SUB_Reg(src) {
        const r = this.sub8(this._r.a, this.getReg(src), 0);
        this._r.a = r.value;
        this._r.f = r.flags;
        this._r.m = src === 6 ? 2 : 1;
        this._r.t = src === 6 ? 8 : 4;
    },

    SUB_Imm() {
        const v = MMU.rb(this._r.pc); this._r.pc++;
        const r = this.sub8(this._r.a, v, 0);
        this._r.a = r.value;
        this._r.f = r.flags;
        this._r.m = 2;
        this._r.t = 8;
    },

    /* Family #19  SBC A,r/n — opcodes 98..9F and DE */
    SBC_A_Reg(src) {
        const carry = (this._r.f & FLAG_C) ? 1 : 0;
        const r = this.sub8(this._r.a, this.getReg(src), carry);
        this._r.a = r.value;
        this._r.f = r.flags;
        this._r.m = src === 6 ? 2 : 1;
        this._r.t = src === 6 ? 8 : 4;
    },

    SBC_A_Imm() {
        const v = MMU.rb(this._r.pc); this._r.pc++;
        const carry = (this._r.f & FLAG_C) ? 1 : 0;
        const r = this.sub8(this._r.a, v, carry);
        this._r.a = r.value;
        this._r.f = r.flags;
        this._r.m = 2;
        this._r.t = 8;
    },

    /* ------------------------------------------------------------------ *
     *  Logical ops on A
     * ------------------------------------------------------------------ */

    /* Family #20  AND r/n — opcodes A0..A7 and E6 */
    AND_Reg(src) {
        const r = this.and8(this._r.a, this.getReg(src));
        this._r.a = r.value;
        this._r.f = r.flags;
        this._r.m = src === 6 ? 2 : 1;
        this._r.t = src === 6 ? 8 : 4;
    },

    AND_Imm() {
        const v = MMU.rb(this._r.pc); this._r.pc++;
        const r = this.and8(this._r.a, v);
        this._r.a = r.value;
        this._r.f = r.flags;
        this._r.m = 2;
        this._r.t = 8;
    },

    /* Family #21  OR r/n — opcodes B0..B7 and F6 */
    OR_Reg(src) {
        const r = this.or8(this._r.a, this.getReg(src));
        this._r.a = r.value;
        this._r.f = r.flags;
        this._r.m = src === 6 ? 2 : 1;
        this._r.t = src === 6 ? 8 : 4;
    },

    OR_Imm() {
        const v = MMU.rb(this._r.pc); this._r.pc++;
        const r = this.or8(this._r.a, v);
        this._r.a = r.value;
        this._r.f = r.flags;
        this._r.m = 2;
        this._r.t = 8;
    },

    /* Family #22  XOR r/n — opcodes A8..AF and EE */
    XOR_Reg(src) {
        const r = this.xor8(this._r.a, this.getReg(src));
        this._r.a = r.value;
        this._r.f = r.flags;
        this._r.m = src === 6 ? 2 : 1;
        this._r.t = src === 6 ? 8 : 4;
    },

    XOR_Imm() {
        const v = MMU.rb(this._r.pc); this._r.pc++;
        const r = this.xor8(this._r.a, v);
        this._r.a = r.value;
        this._r.f = r.flags;
        this._r.m = 2;
        this._r.t = 8;
    },

    /* Family #23  CP r/n — opcodes B8..BF and FE — A is preserved */
    CP_Reg(src) {
        const r = this.sub8(this._r.a, this.getReg(src), 0);
        this._r.f = r.flags;
        this._r.m = src === 6 ? 2 : 1;
        this._r.t = src === 6 ? 8 : 4;
    },

    CP_Imm() {
        const v = MMU.rb(this._r.pc); this._r.pc++;
        const r = this.sub8(this._r.a, v, 0);
        this._r.f = r.flags;
        this._r.m = 2;
        this._r.t = 8;
    },

    /* ------------------------------------------------------------------ *
     *  INC / DEC of 8-bit and 16-bit values
     * ------------------------------------------------------------------ */

    /* Family #24  INC r/(HL) — opcodes 04,0C,14,1C,24,2C,34,3C */
    INC_Reg(src) {
        const old = this.getReg(src);
        const result = (old + 1) & 0xFF;

        let flags = this._r.f & FLAG_C;       // C preserved
        if (result === 0)               flags |= FLAG_Z;
        if ((old & 0x0F) === 0x0F)       flags |= FLAG_H;
        flags &= ~FLAG_N;                // N cleared

        this.setReg(src, result);
        this._r.f = flags;
        this._r.m = src === 6 ? 3 : 1;
        this._r.t = src === 6 ? 12 : 4;
    },

    /* Family #25  DEC r/(HL) — opcodes 05,0D,15,1D,25,2D,35,3D */
    DEC_Reg(src) {
        const old = this.getReg(src);
        const result = (old - 1) & 0xFF;

        let flags = this._r.f & FLAG_C;       // C preserved
        if (result === 0)               flags |= FLAG_Z;
        if ((old & 0x0F) === 0x00)       flags |= FLAG_H;
        flags |= FLAG_N;                 // N set

        this.setReg(src, result);
        this._r.f = flags;
        this._r.m = src === 6 ? 3 : 1;
        this._r.t = src === 6 ? 12 : 4;
    },

    /* Family #26  INC rr — opcodes 03,13,23,33 */
    INC_Pair(pair) {
        const v = (this.getPair(pair) + 1) & 0xFFFF;
        this.setPair(pair, v);
        this._r.m = 2;
        this._r.t = 8;
    },

    /* Family #27  DEC rr — opcodes 0B,1B,2B,3B */
    DEC_Pair(pair) {
        const v = (this.getPair(pair) - 1) & 0xFFFF;
        this.setPair(pair, v);
        this._r.m = 2;
        this._r.t = 8;
    },

    /* Family #28  ADD HL,rr — opcodes 09,19,29,39
     *      Z preserved; N cleared; H from bit-12 carry; C from bit-16 carry.
     */
    ADD_HL_Pair(pair) {
        const hl = this.getHL();
        const value = this.getPair(pair);
        const result = hl + value;

        let flags = this._r.f & FLAG_Z;        // preserve Z
        if (((hl & 0x0FFF) + (value & 0x0FFF)) > 0x0FFF) flags |= FLAG_H;
        if (result > 0xFFFF)                              flags |= FLAG_C;
        flags &= ~FLAG_N;

        this.setHL(result & 0xFFFF);
        this._r.f = flags;
        this._r.m = 2;
        this._r.t = 8;
    },

    /* Family #29  ADD SP,e8 — opcode E8
     *      flags computed on unsigned ADD of (SP & 0xFF) + e8 and
     *      (SP & 0x0F) + (e8 & 0x0F); Z,N cleared; C,H per above.
     */
    ADD_SP_Imm() {
        const e8 = MMU.rb(this._r.pc); this._r.pc++;
        const signed = (e8 & 0x80) ? e8 - 0x100 : e8;
        const sp = this._r.sp;
        const result = (sp + signed) & 0xFFFF;

        let flags = 0;
        if (((sp & 0x0F) + (e8 & 0x0F)) > 0x0F) flags |= FLAG_H;
        if (((sp & 0xFF) + e8) > 0xFF)         flags |= FLAG_C;
        this._r.sp = result;
        this._r.m = 4;
        this._r.t = 16;
    },

    /* ------------------------------------------------------------------ *
     *  Rotate / shift (single-register, NZ = 0)
     * ------------------------------------------------------------------ */

    _rot_left(v, throughCarry) {
        const oldC = (this._r.f & FLAG_C) ? 1 : 0;
        const newTop = throughCarry ? oldC : (v >> 7);
        const r = ((v << 1) | newTop) & 0xFF;
        this._r.a = r;
        this._r.f = (r === 0 ? FLAG_Z : 0) | ((v >> 7) ? FLAG_C : 0);
    },
    _rot_right(v, throughCarry) {
        const oldC = (this._r.f & FLAG_C) ? 1 : 0;
        const newBot = throughCarry ? oldC : (v & 1);
        const r = ((v >> 1) | (newBot << 7)) & 0xFF;
        this._r.a = r;
        this._r.f = (r === 0 ? FLAG_Z : 0) | ((v & 1) ? FLAG_C : 0);
    },

    /* Family #43  RLCA, RLA, RRCA, RRA — opcodes 07,17,0F,1F */
    RLCA() { this._rot_left(this._r.a, false); this._r.m = 1; this._r.t = 4; },
    RLA()  { this._rot_left(this._r.a, true);  this._r.m = 1; this._r.t = 4; },
    RRCA() { this._rot_right(this._r.a, false);this._r.m = 1;this._r.t = 4; },
    RRA()  { this._rot_right(this._r.a, true); this._r.m = 1; this._r.t = 4; },

    /* ------------------------------------------------------------------ *
     *  CPU control — NOP / HALT / STOP / DI / EI / CCF / SCF / CPL / DAA
     * ------------------------------------------------------------------ */

    /* Family #44 NOP / HALT / STOP / DI / EI */
    NOP() { this._r.m = 1; this._r.t = 4; },

    HALT() {
        /* Real Game Boy flips an internal "halted" latch; the main loop
         * sees it on the next instruction tick. We keep the latch on _r.halt. */
        this._r.halt = 1;
        this._r.m = 1;
        this._r.t = 4;
    },

    STOP() {
        /* STOP is encoded as 10 00 — two bytes. We already consumed the
         * opcode, so swallow the padding byte as well.
         * Stops the CPU until a JoyPad input or similar wake. For now we
         * just latch the halted state, the main loop can check _r.halt. */
        this._r.pc = (this._r.pc + 1) & 0xFFFF;
        this._r.halt = 1;
        this._r.m = 1;
        this._r.t = 4;
    },

    DI() {
        /* Cancels any pending EI; the next IME queue slot stays zero. */
        this._r.ime = 0;
        this._r.ime_pending = 0;
        this._r.m = 1;
        this._r.t = 4;
    },

    EI() {
        /* Effective after the instruction *after* EI. */
        this._r.ime_pending = 1;
        this._r.m = 1;
        this._r.t = 4;
    },

    /* Family #42  Accumulator/flag ops */
    CCF() {
        this._r.f = (this._r.f & FLAG_Z) | ((this._r.f & FLAG_C) ? 0 : FLAG_C);
        this._r.m = 1;
        this._r.t = 4;
    },
    SCF() {
        this._r.f = (this._r.f & FLAG_Z) | FLAG_C;
        this._r.m = 1;
        this._r.t = 4;
    },
    CPL() {
        this._r.a = (~this._r.a) & 0xFF;
        this._r.f |= FLAG_N | FLAG_H;
        this._r.m = 1;
        this._r.t = 4;
    },
    /* DAA — Decimal Adjust Accumulator after an ADD/SUB (BCD).
     *
     *   N = 0 (after ADD):  if (C or A > 0x99) A += 0x60
     *                       if (H or (A & 0x0F) > 0x09) A += 0x06
     *   N = 1 (after SUB):  if (C) A -= 0x60
     *                       if (H) A -= 0x06
     *
     * Z is set from the final result, H is always cleared, N is preserved,
     * C carries the borrow/overflow out of the adjustment.
     */
    DAA() {
        let a = this._r.a;
        let carry = (this._r.f & FLAG_C) !== 0;
        const n = (this._r.f & FLAG_N) !== 0;
        const h = (this._r.f & FLAG_H) !== 0;

        if (!n) {
            if (carry || a > 0x99) {
                a = (a + 0x60) & 0xFF;
                carry = true;
            }
            if (h || (a & 0x0F) > 0x09) {
                a = (a + 0x06) & 0xFF;
            }
        } else {
            if (carry) a = (a - 0x60) & 0xFF;
            if (h)      a = (a - 0x06) & 0xFF;
        }

        let flags = this._r.f & FLAG_N;   // N preserved
        if (a === 0)  flags |= FLAG_Z;
        if (carry)    flags |= FLAG_C;
        /* H is always cleared by DAA */

        this._r.a = a;
        this._r.f = flags;
        this._r.m = 1;
        this._r.t = 4;
    },

    /* ------------------------------------------------------------------ *
     *  Jump / call / return
     * ------------------------------------------------------------------ */

    /* Family #35  JP nn ; JP HL ; JP cc,nn    (cc encoded bits: Z=11, NZ=10, C=01, NC=00)
     * The 8-bit cc field layout (high 3 bits of the opcode) is:
     *      C3 JP nn              (unconditional)
     *      E9 JP HL
     *      D2 JP NC,e3; C2 JP Z,nn; CA JP Z,nn; DA JP C,nn
     *      -> lower 3 bits of opcode for cc bytes form: { !cond, cond1, cond0 }
     * Mapping: cc = (op >> 3) & 0x07 (post-extension), with:
     *      cc=0 NZ  cc=1 Z  cc=2 NC  cc=3 C
     */
    _cond_flags(cc) {
        const f = this._r.f;
        switch (cc) {
            case 0: return (f & FLAG_Z) === 0;   // NZ
            case 1: return (f & FLAG_Z) !== 0;   // Z
            case 2: return (f & FLAG_C) === 0;   // NC
            case 3: return (f & FLAG_C) !== 0;   // C
        }
        return false;
    },

    JP_Imm(cond /* 0..3 or -1 for unconditional */) {
        const addr = MMU.rw(this._r.pc);
        this._r.pc = (this._r.pc + 2) & 0xFFFF;
        if (cond < 0 || this._cond_flags(cond)) {
            this._r.pc = addr;
            this._r.m = 4;
            this._r.t = 16;
        } else {
            this._r.m = 3;
            this._r.t = 12;
        }
    },

    JP_HL() {
        this._r.pc = this.getHL();
        this._r.m = 1;
        this._r.t = 4;
    },

    /* Family #36  JR e8 ; JR cc,e8 */
    JR_Imm(cond) {
        const e8 = MMU.rb(this._r.pc);
        this._r.pc++;
        const signed = (e8 & 0x80) ? e8 - 0x100 : e8;
        const taken = (cond < 0) || this._cond_flags(cond);
        if (taken) {
            this._r.pc = (this._r.pc + signed) & 0xFFFF;
            this._r.m = 3;
            this._r.t = 12;
        } else {
            this._r.m = 2;
            this._r.t = 8;
        }
    },

    /* Family #37  CALL nn ; CALL cc,nn */
    CALL_Imm(cond) {
        const addr = MMU.rw(this._r.pc);
        this._r.pc = (this._r.pc + 2) & 0xFFFF;
        const taken = (cond < 0) || this._cond_flags(cond);
        if (taken) {
            /* push PC */
            this._r.sp = (this._r.sp - 1) & 0xFFFF;
            MMU.wb(this._r.sp, (this._r.pc >> 8) & 0xFF);
            this._r.sp = (this._r.sp - 1) & 0xFFFF;
            MMU.wb(this._r.sp, this._r.pc & 0xFF);
            this._r.pc = addr;
            this._r.m = 6;
            this._r.t = 24;
        } else {
            this._r.m = 3;
            this._r.t = 12;
        }
    },

    /* Family #38  RET ; RET cc    (opcodes C9, C0, C8, D0, D8) */
    RET(cond) {
        const taken = (cond < 0) || this._cond_flags(cond);
        if (taken) {
            const lo = MMU.rb(this._r.sp);
            this._r.sp = (this._r.sp + 1) & 0xFFFF;
            const hi = MMU.rb(this._r.sp);
            this._r.sp = (this._r.sp + 1) & 0xFFFF;
            this._r.pc = (hi << 8) | lo;
            this._r.m = 4;
            this._r.t = 16;
        } else {
            this._r.m = 2;
            this._r.t = 8;
        }
    },

    /* Family #39 RETI — opcode D9
     * Conceptually RET + EI; the IME latches immediately after this RET.
     */
    RETI() {
        const lo = MMU.rb(this._r.sp);
        this._r.sp = (this._r.sp + 1) & 0xFFFF;
        const hi = MMU.rb(this._r.sp);
        this._r.sp = (this._r.sp + 1) & 0xFFFF;
        this._r.pc = (hi << 8) | lo;
        this._r.ime = 1;
        this._r.ime_pending = 0;
        this._r.m = 4;
        this._r.t = 16;
    },

    /* Family #40 RST 00..38 — opcodes C7,CF,D7,DF,E7,EF,F7,FF */
    RST(addr) {
        const ret = this._r.pc;
        this._r.sp = (this._r.sp - 1) & 0xFFFF;
        MMU.wb(this._r.sp, (ret >> 8) & 0xFF);
        this._r.sp = (this._r.sp - 1) & 0xFFFF;
        MMU.wb(this._r.sp, ret & 0xFF);
        this._r.pc = addr & 0xFFFF;
        this._r.m = 4;
        this._r.t = 16;
    },

    /* ------------------------------------------------------------------ *
     *  CB-prefixed instruction set
     *
     *  Second opcode byte layout:
     *      00 RLC r | 01 RRC r | 10 RL r  | 11 RR r
     *      100 SLA  | 101 SRA   | 110 SRL
     *      111 SWAP r
     *      0 BIT b,r  (0x40-0x7F)   1 RES b,r (0x80-0xBF)   2 SET b,r (0xC0-0xFF)
     *
     *  r = opcode & 0x07  (0 B, 1 C, 2 D, 3 E, 4 H, 5 L, 6 (HL), 7 A)
     *  b = (opcode >> 3) & 0x07
     *
     *  Timing:  2 M / 8 T for register operands
     *            4 M / 16 T for (HL) operands
     *            3 M / 12 T for BIT b,(HL)  (it only reads memory)
     * ------------------------------------------------------------------ */

    /* Rotates/shifts on r or (HL). `kind` selects the operation. */
    _cb_shift(kind, src) {
        const v = this.getReg(src);
        let r, carryOut = 0;

        switch (kind) {
            case 0: // RLC — rotate left, bit 7 -> bit 0
                carryOut = (v >> 7) & 1;
                r = ((v << 1) | carryOut) & 0xFF;
                break;
            case 1: // RRC — rotate right, bit 0 -> bit 7
                carryOut = v & 1;
                r = ((v >> 1) | (carryOut << 7)) & 0xFF;
                break;
            case 2: // RL — rotate left through carry
                carryOut = (v >> 7) & 1;
                r = ((v << 1) | ((this._r.f & FLAG_C) ? 1 : 0)) & 0xFF;
                break;
            case 3: // RR — rotate right through carry
                carryOut = v & 1;
                r = ((v >> 1) | ((this._r.f & FLAG_C) ? 0x80 : 0)) & 0xFF;
                break;
            case 4: // SLA — shift left arithmetic, bit 0 filled with 0
                carryOut = (v >> 7) & 1;
                r = (v << 1) & 0xFF;
                break;
            case 5: // SRA — shift right arithmetic, bit 7 preserved
                carryOut = v & 1;
                r = ((v >> 1) | (v & 0x80)) & 0xFF;
                break;
            default: // SRL — shift right logical, bit 7 filled with 0
                carryOut = v & 1;
                r = (v >> 1) & 0xFF;
                break;
        }

        this.setReg(src, r);

        /* Z from result; N = 0; H = 0; C = bit shifted out */
        let flags = 0;
        if (r === 0)     flags |= FLAG_Z;
        if (carryOut)    flags |= FLAG_C;
        this._r.f = flags;

        this._r.m = src === 6 ? 4 : 2;
        this._r.t = src === 6 ? 16 : 8;
    },

    /* Family #34  SWAP — swap the upper and lower nibbles */
    _cb_swap(src) {
        const v = this.getReg(src);
        const r = ((v << 4) | (v >> 4)) & 0xFF;
        this.setReg(src, r);
        /* Z from result; N = 0; H = 0; C = 0 */
        this._r.f = (r === 0) ? FLAG_Z : 0;
        this._r.m = src === 6 ? 4 : 2;
        this._r.t = src === 6 ? 16 : 8;
    },

    /* Family #30  BIT b,r/(HL) — tests a bit, Z = NOT(bit) */
    _cb_bit(bit, src) {
        const v = this.getReg(src);
        const set = (v >> bit) & 1;
        /* Z = NOT(bit); N = 0; H = 1; C unchanged */
        this._r.f = (this._r.f & FLAG_C) | FLAG_H | (set ? 0 : FLAG_Z);
        this._r.m = src === 6 ? 3 : 2;
        this._r.t = src === 6 ? 12 : 8;
    },

    /* Family #31  SET b,r/(HL) — sets a bit; flags unchanged */
    _cb_set(bit, src) {
        const v = this.getReg(src);
        this.setReg(src, v | (1 << bit));
        this._r.m = src === 6 ? 4 : 2;
        this._r.t = src === 6 ? 16 : 8;
    },

    /* Family #32  RES b,r/(HL) — resets a bit; flags unchanged */
    _cb_res(bit, src) {
        const v = this.getReg(src);
        this.setReg(src, v & ~(1 << bit) & 0xFF);
        this._r.m = src === 6 ? 4 : 2;
        this._r.t = src === 6 ? 16 : 8;
    },

    /* Executes one CB-prefixed instruction. The 0xCB prefix byte has
     * already been consumed by exec(); we fetch the second opcode here. */
    execCB() {
        const opcode = MMU.rb(this._r.pc);
        this._r.pc = (this._r.pc + 1) & 0xFFFF;

        const src = opcode & 0x07;

        /* Top 3 bits select the rotate/shift/swap group (0x00-0x3F). */
        if (opcode < 0x40) {
            const kind = (opcode >> 3) & 0x07;   // 0 RLC,1 RRC,2 RL,3 RR,4 SLA,5 SRA,6 SRL,7 SWAP
            if (kind === 7) this._cb_swap(src);
            else            this._cb_shift(kind, src);
            return;
        }

        const bit = (opcode >> 3) & 0x07;

        /* 0x40-0x7F BIT, 0x80-0xBF RES, 0xC0-0xFF SET */
        if (opcode < 0x80)      this._cb_bit(bit, src);
        else if (opcode < 0xC0) this._cb_res(bit, src);
        else                    this._cb_set(bit, src);
    },

    /* ------------------------------------------------------------------ *
     *  Main dispatch — exec() decodes + executes ONE opcode.
     *  Returns nothing.
     * ------------------------------------------------------------------ */

    exec(cb /* optional CB-prefixed instruction dispatcher */ ) {
        const opcode = MMU.rb(this._r.pc);
        this._r.pc = (this._r.pc + 1) & 0xFFFF;
        /* ---- 8-bit register / register moves: 0x40..0x7F (excl. 0x76=HALT) */
        if ((opcode & 0xC0) === 0x40 && opcode !== 0x76) {
            const dest   = (opcode >> 3) & 0x07;
            const source =  opcode       & 0x07;
            this.LD_Reg_Reg(dest, source);
            return;
        }
        if (opcode === 0x76) { this.HALT(); return; }

        /* ---- Row-major opcode map ---- */
        switch (opcode) {
            /* 0x00 NOP */
            case 0x00: this.NOP(); return;

            /* ----- LD A,(BC/DE) and  LD (BC/DE),A  (#5,#6) */
            case 0x02: this.LD_Pair_ToA(0); return;     // (BC) <- A
            case 0x0A: this.LD_A_FromPair(0); return;   // A <- (BC)
            case 0x12: this.LD_Pair_ToA(1); return;     // (DE) <- A
            case 0x1A: this.LD_A_FromPair(1); return;   // A <- (DE)

            /* ----- LD (HL±),A and  LD A,(HL±)  (#10) */
            case 0x22: this.LD_HLInc_FromA(); return;
            case 0x2A: this.LD_A_FromHLInc(); return;
            case 0x32: this.LD_HLDec_FromA(); return;
            case 0x3A: this.LD_A_FromHLDec(); return;

            /* ----- 8-bit immediate LD:  0x06,0x0E,0x16,0x1E,0x26,0x2E,0x36,0x3E */
            case 0x06: case 0x0E: case 0x16: case 0x1E:
            case 0x26: case 0x2E: case 0x36: case 0x3E: {
                const dest = (opcode >> 3) & 0x07;
                if (opcode === 0x36) this.LD_AtHL_Imm();
                else                 this.LD_Imm(dest);
                return;
            }

            /* ----- 16-bit immediate LD:  0x01,0x11,0x21,0x31 */
            case 0x01: this.LD_Pair_Imm(0); return;
            case 0x11: this.LD_Pair_Imm(1); return;
            case 0x21: this.LD_Pair_Imm(2); return;
            case 0x31: this.LD_Pair_Imm(3); return;

            /* ----- LD A,(0xFF00+C) and LD (0xFF00+C),A   (#9) */
            case 0xE2: this.LD_HighC_FromA(); return;
            case 0xF2: this.LD_A_FromHighC(); return;

            /* ----- LD A,(nn) and LD (nn),A  (#7,#8) */
            case 0xEA: this.LD_ImmAddr_ToA(); return;
            case 0xFA: this.LD_A_FromImmAddr(); return;

            /* ----- LD HL,SP+e8 and LD SP,HL  (#11,#12) */
            case 0xF8: this.LD_HL_SP_Imm(); return;
            case 0xF9: this.LD_SP_FromHL(); return;

            /* ----- PUSH  (#13) */
            case 0xC5: this.PUSH(0); return;   // BC
            case 0xD5: this.PUSH(1); return;   // DE
            case 0xE5: this.PUSH(2); return;   // HL
            case 0xF5: this.PUSH(3); return;   // AF

            /* ----- POP   (#14) */
            case 0xC1: this.POP(0); return;    // BC
            case 0xD1: this.POP(1); return;    // DE
            case 0xE1: this.POP(2); return;    // HL
            case 0xF1: this.POP(3); return;    // AF

            /* ----- 8-bit ALU rows   (#15..#23, #42) */
            case 0x04: case 0x0C: case 0x14: case 0x1C:
            case 0x24: case 0x2C: case 0x3C:
                this.INC_Reg((opcode >> 3) & 0x07); return;

            case 0x05: case 0x0D: case 0x15: case 0x1D:
            case 0x25: case 0x2D: case 0x3D:
                this.DEC_Reg((opcode >> 3) & 0x07); return;

            /* 16-bit INC/DEC/ADD-HL/SP-relative */
            case 0x03: this.INC_Pair(0); return;
            case 0x13: this.INC_Pair(1); return;
            case 0x23: this.INC_Pair(2); return;
            case 0x33: this.INC_Pair(3); return;

            case 0x0B: this.DEC_Pair(0); return;
            case 0x1B: this.DEC_Pair(1); return;
            case 0x2B: this.DEC_Pair(2); return;
            case 0x3B: this.DEC_Pair(3); return;

            case 0x09: this.ADD_HL_Pair(0); return;
            case 0x19: this.ADD_HL_Pair(1); return;
            case 0x29: this.ADD_HL_Pair(2); return;
            case 0x39: this.ADD_HL_Pair(3); return;

            case 0xE8: this.ADD_SP_Imm(); return;

            /* ADD A,r   #15  — row 80..87 */
            case 0x80: case 0x81: case 0x82: case 0x83:
            case 0x84: case 0x85: case 0x86: case 0x87:
                this.ADD_A_Reg(opcode & 0x07); return;

            /* ADC A,r   #17 — row 88..8F */
            case 0x88: case 0x89: case 0x8A: case 0x8B:
            case 0x8C: case 0x8D: case 0x8E: case 0x8F:
                this.ADC_A_Reg(opcode & 0x07); return;

            /* SUB r   #18 — row 90..97 */
            case 0x90: case 0x91: case 0x92: case 0x93:
            case 0x94: case 0x95: case 0x96: case 0x97:
                this.SUB_Reg(opcode & 0x07); return;

            /* SBC A,r   #19 — row 98..9F */
            case 0x98: case 0x99: case 0x9A: case 0x9B:
            case 0x9C: case 0x9D: case 0x9E: case 0x9F:
                this.SBC_A_Reg(opcode & 0x07); return;

            /* AND r   #20 — row A0..A7 */
            case 0xA0: case 0xA1: case 0xA2: case 0xA3:
            case 0xA4: case 0xA5: case 0xA6: case 0xA7:
                this.AND_Reg(opcode & 0x07); return;

            /* XOR r   #22 — row A8..AF */
            case 0xA8: case 0xA9: case 0xAA: case 0xAB:
            case 0xAC: case 0xAD: case 0xAE: case 0xAF:
                this.XOR_Reg(opcode & 0x07); return;

            /* OR r    #21 — row B0..B7 */
            case 0xB0: case 0xB1: case 0xB2: case 0xB3:
            case 0xB4: case 0xB5: case 0xB6: case 0xB7:
                this.OR_Reg(opcode & 0x07); return;

            /* CP r    #23 — row B8..BF */
            case 0xB8: case 0xB9: case 0xBA: case 0xBB:
            case 0xBC: case 0xBD: case 0xBE: case 0xBF:
                this.CP_Reg(opcode & 0x07); return;

            /* Immediate ALU ops   (#16,#17,#18,#19,#20,#21,#22,#23 imm) */
            case 0xC6: this.ADD_A_Imm(); return;
            case 0xCE: this.ADC_A_Imm(); return;
            case 0xD6: this.SUB_Imm();   return;
            case 0xDE: this.SBC_A_Imm(); return;
            case 0xE6: this.AND_Imm();   return;
            case 0xF6: this.OR_Imm();    return;
            case 0xEE: this.XOR_Imm();   return;
            case 0xFE: this.CP_Imm();    return;

            /* Rotate A   #43   — 0x07,0x0F,0x17,0x1F */
            case 0x07: this.RLCA(); return;
            case 0x0F: this.RRCA(); return;
            case 0x17: this.RLA();  return;
            case 0x1F: this.RRA();  return;

            /* CPU control   #44 */
            case 0x27: this.DAA(); return;                // DAA  #42
            case 0x2F: this.CPL(); return;              // CPL  #42
            case 0x37: this.SCF(); return;              // SCF  #42
            case 0x3F: this.CCF(); return;              // CCF  #42
            case 0xF3: this.DI(); return;               // DI
            case 0xFB: this.EI(); return;               // EI
            case 0x10: this.STOP(); return;             // STOP

            /* CB-prefixed opcodes (CB 00..CB FF) */
            case 0xCB: {
                this.execCB();
                return;
            }

            /* JP nn (#35 uncond) / JP HL / JP cc,nn */
            case 0xC3: this.JP_Imm(-1); return;
            case 0xE9: this.JP_HL();   return;
            case 0xC2: this.JP_Imm(0); return;    // JP NZ,nn
            case 0xCA: this.JP_Imm(1); return;    // JP Z,nn
            case 0xD2: this.JP_Imm(2); return;    // JP NC,nn
            case 0xDA: this.JP_Imm(3); return;    // JP C,nn

            /* JR e8 (#36 uncond) / JR cc,e8 */
            case 0x18: this.JR_Imm(-1); return;   // JR
            case 0x20: this.JR_Imm(0); return;    // JR NZ
            case 0x28: this.JR_Imm(1); return;    // JR Z
            case 0x30: this.JR_Imm(2); return;    // JR NC
            case 0x38: this.JR_Imm(3); return;    // JR C

            /* CALL nn / CALL cc,nn  (#37) */
            case 0xCD: this.CALL_Imm(-1); return; // CALL
            case 0xC4: this.CALL_Imm(0); return;  // CALL NZ
            case 0xCC: this.CALL_Imm(1); return;  // CALL Z
            case 0xD4: this.CALL_Imm(2); return;  // CALL NC
            case 0xDC: this.CALL_Imm(3); return;  // CALL C

            /* RET / RET cc  (#38) */
            case 0xC9: this.RET(-1); return;      // RET
            case 0xC0: this.RET(0); return;       // RET NZ
            case 0xC8: this.RET(1); return;       // RET Z
            case 0xD0: this.RET(2); return;       // RET NC
            case 0xD8: this.RET(3); return;       // RET C

            /* RETI (#39) */
            case 0xD9: this.RETI(); return;

            /* RST 00..38 (#40) */
            case 0xC7: this.RST(0x00); return;
            case 0xCF: this.RST(0x08); return;
            case 0xD7: this.RST(0x10); return;
            case 0xDF: this.RST(0x18); return;
            case 0xE7: this.RST(0x20); return;
            case 0xEF: this.RST(0x28); return;
            case 0xF7: this.RST(0x30); return;
            case 0xFF: this.RST(0x38); return;

            default:
                /* Unknown opcode — advance timing, do nothing. */
                this._r.m = 1;
                this._r.t = 4;
                return;
        }
    },
};

export default Z80;
