import MMU from "../memory/MMU.js";

const Z80= {
    //Time clock: The Z80 holds 2 types of clock (m and t)
    _clock: {m:0, t:0},

    //Register set
    _r:{
        a:0, b:0, c:0, d:0, e:0, h:0, l:0, f:0, //8-bit registers 
        pc:0, sp:0, //16-bit registers 
        m:0, t:0 //clock for last intruction
    },

    FLAG_Z: 0x80,
    FLAG_N: 0x40,
    FLAG_H: 0x20,
    FLAG_C: 0x10,

    //unused bits of F stay zero
    cleanFlags(){
        this._r.f &= 0xF0 
    },

    getHL(){
        return (this._r.h<<8) | this._r.l;
    },

    getReg(index){
        switch(index){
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
    
    setReg(index,value){
        value &= 0xFF;

        switch(index){
            case 0:  this._r.b=value; break;
            case 1:  this._r.c=value; break;
            case 2:  this._r.d=value; break;
            case 3:  this._r.e=value; break;
            case 4:  this._r.h=value; break;
            case 5:  this._r.l=value; break;
            case 6:  MMU.wb(this.getHL(),value); break;
            case 7:  this._r.a=value; break;
        }
    },
    
    getPair(index){
        switch(index){
            case 0:
                return (this._r.b<<8) | this._r.c; //BC
            case 1:
                return (this._r.d<<8) | this._r.e; //DE
            case 2:
                return (this._r.h<<8) | this._r.l; //HL
            case 3:
                return this._r.sp; //SP
        }
    },
    
    getStackPair(index){
        switch(index){
            case 0:
                return (this._r.b<<8) | this._r.c; //BC
            case 1:
                return (this._r.d<<8) | this._r.e; //DE
            case 2:
               return (this._r.h<<8) | this._r.l; //HL    
            case 3:
                return (this._r.a<<8) | this._r.f; //AF
        }
    },

    setPair(index,value){
        value&=0xFFFF;

        switch(index){
            case 0:{
                //BC
                this._r.b=(value>>8) & 0xFF;
                this._r.c=value & 0xFF;
                break;
            }
            case 1:{
                //DE
                this._r.d=(value>>8) & 0xFF;
                this._r.e=value & 0xFF;
                break;
            }
            case 2:{
                //HL
                this._r.h=(value>>8) & 0xFF;
                this._r.l=value & 0xFF;
                break;
            }
            case 3:{
                //SP
                this._r.sp=value;
                break;
            }
        }
    },

    setStackPair(index, value) {
    value &= 0xFFFF;

    switch(index) {
        case 0:
            // BC
            this._r.b = (value >> 8) & 0xFF;
            this._r.c = value & 0xFF;
            break;

        case 1:
            // DE
            this._r.d = (value >> 8) & 0xFF;
            this._r.e = value & 0xFF;
            break;

        case 2:
            // HL
            this._r.h = (value >> 8) & 0xFF;
            this._r.l = value & 0xFF;
            break;

        case 3:
            // AF
            this._r.a = (value >> 8) & 0xFF;
            this._r.f = value & 0xF0;
            break;
    }
    },

    setHL(value){
        value &= 0xFFFF;

        this._r.h=(value >> 8) & 0xFF;
        this._r.l=value & 0xFF;
    },

    add8(a,b, carry=0){
        const result= a+b;
        let flags=0;

        //Zero
        if((result & 0xFF)===0){
            flags |= this.FLAG_Z;
        }

        //Half carry
        if(((a & 0x0F)+(b & 0x0F)+carry)> 0x0F){
            flags |= this.FLAG_H;
        }

        //Carry
        if(result>0xFF){
            flags|=this.FLAG_C;
        }
        
        return {
            value: result & 0xFF,
            flags
        };
    },

    ADD_A(source){
        const value= this.getReg(source);

        const result=this.add8(this._r.a,value);

        this._r.a=result.value;
        this._r.f=result.flags;
    },
    
    //ADD A,n
    ADD_A_Imm(){
        const value = MMU.rb(this._r.pc++);

        const result = this.add8(this._r.a,value);

        this._r.a=result.value;
        this._r.f=result.flags;
    },

    //ADC A,r/n
    ADC_A_reg(index){
        const value=this.getReg(index);

        const carry=(this._r.f & this.FLAG_C) ? 1 : 0;

        const result=this.add8(this._r.a,value,carry);

        this._r.a=result.value;
        this._r.f=result.flags;

        this._r.m= index === 6 ? 2 : 1;
        this._r.t= index === 6 ? 8 : 4;
    },

    sub8(a,b, carry=0){
        const result= a-b;
        let flags = this.FLAG_N;

        //Zero
        if((result & 0xFF)===0){
            flags |= this.FLAG_Z;
        }

        //Half borrow
        if((a & 0x0F)<((b & 0x0F)+carry)){
            flags |= this.FLAG_H;
        }

        //Borrow
        if(a<b){
            flags |= this.FLAG_C
        }

        return {
            value: result & 0xFF,
            flags
        };
    },

    //compare register a with register b (CP B)
    CP_Reg(index){
        const value=this.getReg(index);

        const result= this.sub8(this._r.a,value);

        this._r.f=result.flags;

        this._r.m= index === 6 ? 2 : 1;
        this._r.t= index === 6 ? 8 : 4;
    },
    
    CP_Reg(){
        const value=MMU.rb(this._r.pc++);

        const result= this.sub8(this._r.a,value);

        this._r.f=result.flags;

        this._r.m = 2;
        this._r.t = 8;
    },

    NOP() {
    this._r.m = 1;
    this._r.t = 4;
    },

    //PUSH 
    PUSH(pair){
        const value = this.getPair(pair);

        this._r.sp--;

        MMU.wb(this._r.sp,(value>>8) & 0xFF)

        this._r.sp--;

        MMU.wb(this._r.sp,value & 0xFF)

        this._r.m=4;
        this._r.t=16;
    },

    //POP HL
    POPHL(){
        this._r.l=MMU.rb(this._r.sp);
        this._r.sp++;

        this._r.h=MMU.rb(this._r.sp);
        this._r.sp++;

        this._r.m=3;
        this._r.t=12;
    },

    //Find the data at a specific memory address, and load it into CPU register x
    LD(dest,source){
        const value= this.getReg(source);
        this.setReg(dest,value);
    },

    SUB(source){
        const value=this.getReg(source);

        const result=this.sub8(this._r.a,value);

        this._r.a=result.value;
        this._r.f=result.flags;

        this._r.m=1;
        this._r.t=4;
    },

    //SUB n
    SUBImm(){
        const value=MMU.rb(this._r.pc++);

        const result=this.sub8(this._r.a,value);

        this._r.a=result.value;
        this._r.f=result.flags;

        this._r.m=2;
        this._r.t=8;
    },
    
    //SBC A,r/n
    SBC_A_Reg(index){
        const value=this.getReg(index);

        const carry = (this._r.f & this.FLAG_C) ? 1 : 0;

        const result=this.sub8(this._r.a,value,carry);

        this._r.a=result.value;
        this._r.f=result.flags;

        this._r.m= index === 6 ? 2 : 1;
        this._r.t= index === 6 ? 8 : 4;
    },
    //LD r,n
    LDImm(dest){
        const value=MMU.rb(this._r.pc++);

        this.setReg(dest,value);

        this._r.m= dest === 6 ? 3 : 2;
        this._r.t= dest === 6 ? 12 : 8;
    },

    //LD rr,nn
    LDPairImm(pair){
        const value=MMU.rw(this._r.pc);

        this._r.pc+=2;

        this.setPair(pair,value);

        this._r.m=3;
        this._r.t=12;
    },

    //LD (HL),n,
    LDHLImm(dest){
        const value= MMU.rb(this._r.pc++);

        this.setReg(dest, value);

        this._r.m= dest === 6 ? 3 : 2;
        this._r.t= dest === 6 ? 12 : 8;
    },

    //LD A,(BC/DE)
    LD_A_FromPair(pair){
        const address= this.getPair(pair);

        this._r.a=MMU.rb(address);

        this._r.m=2;
        this_r.t=8;
    },

    //LD A,(nn)
    LD_A_FromAddress(){
        const address=MMU.rw(this._r.pc);

        this._r.pc+=2;

        this._r.a=MMU.rb(address);

        this._r.m=4;
        this._r.m=16;
    },
    //LD (nn),A
    LD_A_ToAddress(){
        const address=MMU.rw(this._r.pc);

        this._r.pc+=2;

        MMU.wb(address,this._r.a);

        this._r.m=4;
        this._r.t=16;
    },
    
    //LD A,(C) 
    LD_A_FromC(){
        const address= 0xFF00+this._r.c;

        this._r.a=MMU.rb(address);

        this._r.m=2;
        this._r.t=8;
    },
    
    // LD (C),A
        LD_C_FromA(){
        const address= 0xFF00+this._r.c;

        MMU.wb(address,this._r.a);

        this._r.m=2;
        this._r.t=8;
    },

    //LD A,(HL+)
    LD_A_FromHLInc(){
        const address=this.getPair(2); //HL

        this._r.a=MMU.rb(address);

        this.setHL((address+1) & 0xFFFF);

        this._r.m=2;
        this._r.t=8;
    },

    //LD A,(HL-)
        LD_A_FromHLDec(){
        const address=this.getPair(2); //HL

        this._r.a=MMU.rb(address);

        this.setHL((address-1) & 0xFFFF);

        this._r.m=2;
        this._r.t=8;
    },

    //LD (HL+),A
    LD_HLInc_FromA(){
        const address=this.getPair(2); //HL

        MMU.wb(address,this._r.a);

        this.setHL((address+1) & 0xFFFF);

        this._r.m=2;
        this._r.t=8;
    },
    
    //LD (HL-),A
        LD_HLDec_FromA(){
        const address=this.getPair(2); //HL

        MMU.wb(address,this._r.a);

        this.setHL((address-1) & 0xFFFF);

        this._r.m=2;
        this._r.t=8;
    },
    
    //LD HL,SP+e8
    LD_HL_SP_e8(){
        const offset=MMU.rb(this._r.pc++);

        const signedOffset= offset & 0x80 ? offset - 0x100 : offset;

        const result = (this._r.sp+signedOffset) & 0xFFFF;

        let flags=0;

        //half carry 
        if(((this._r.sp & 0x0F)+(offset & 0x0F)) > 0x0F){
            flags |= this.FLAG_H;
        }

        //carry
        if(((this._r.sp & 0xFF)+offset ) > 0xFF){
            flags |= this.FLAG_C;
        }

        this.setHL(result);

        this._r.m=3;
        this._r.t=12;
    },
    
    //LD SP,HL
    LP_SP_HL(){
        this._r.sp=this.getPair(2);

        this._r.m=2;
        this._r.t=8;
    },
    
    //POP rr
    POP(pair){
        const low = MMU.rb(this._r.sp);
        this._r.sp++;

        const high=MMU.rb(this._r.sp);
        this._r.sp++;

        const value = low | (high<<8);

        this.setStackPair(pair,value);

        this._r.m=3;
        this._r.t=12; 
    },
    
    //AND r/n
    AND_Reg(index){
        const value = this.getReg(index);

        this._r.a=this._r.a & value;

        this._r.f=this.FLAG_H;

        if(this._r.a===0){
            this._r.f |= this.FLAG_H;
        }

        this._r.m= index === 6 ? 2 : 1;
        this._r.t= index === 6 ? 8 : 4;
    },
    
    //OR r/n
    OR_Reg(index){
        const value = this.getReg(index);

        this._r.a=this._r.a | value;

        // OR always:
        // Z = result == 0
        // N = 0
        // H = 0
        // C = 0
        this._r.f=0;

        if(this._r.a===0){
            this._r.f |= this.FLAG_Z;
        }

        this._r.m= index === 6 ? 2 : 1;
        this._r.t= index === 6 ? 8 : 4;
    },
    
    OR_Imm(){
        const value = MMU.rb(this._r.pc++);

        this._r.a=this._r.a | value;

        // OR always:
        // Z = result == 0
        // N = 0
        // H = 0
        // C = 0
        this._r.f=0;

        if(this._r.a===0){
            this._r.f |= this.FLAG_Z;
        }

        this._r.m=  2;
        this._r.t= 8;
    },
    
    //XOR r/n
    XOR_Reg(index){
        const value=this.getReg(index);

        this._r.a=this._r.a^value;

        // XOR:
        // Z = result == 0
        // N = 0
        // H = 0
        // C = 0
        this._r.f=0;

        if(this._r.a===0){
            this._r.f |= this.FLAG_Z;
        }

        this._r.m= index === 6 ? 2 : 1;
        this._r.t= index === 6 ? 8 : 4;
    },
    
    XOR_Imm(){
        const value = MMU.rb(this._r.pc++);

        this._r.a=this._r.a^value;

        // XOR:
        // Z = result == 0
        // N = 0
        // H = 0
        // C = 0
        this._r.f=0;

        if(this._r.a===0){
            this._r.f |= this.FLAG_Z;
        }

        this._r.m= 2;
        this._r.t= 8;
    },
    
    //INC r/(HL)
    INC_Reg(index){
        const value= this.getReg(index);

        const result= (value+1) & 0xFF;

        let flags= this._r.f & this.FLAG_C;

        //zero
        if(result===0){
            flags |= this.FLAG_Z;
        }

        //Half carry
        if((value & 0x0F)===0x0F){
            flags |= this.FLAG_H;
        }

        //N=0
        flags &= ~this.FLAG_N;

        this.setReg(index,result);

        this._r.f= flags;

        this._r.m= index === 6 ? 3 : 1;
        this._r.t= index === 6 ? 12 : 4;
    },
    
    //DEC r/(HL)
    DEC_Reg(index){
        const value= this.getReg(index);

        const result= (value-1) & 0xFF;

        let flags= this._r.f & this.FLAG_C;

        //zero
        if(result===0){
            flags |= this.FLAG_Z;
        }

        //subtraction
        flags |=~this.FLAG_N;

        //Half borrow
        if((value & 0x0F)=== 0){
            flags |= this.FLAG_H;
        }

  

        this.setReg(index,result);

        this._r.f= flags;

        this._r.m= index === 6 ? 3 : 1;
        this._r.t= index === 6 ? 12 : 4;
    },
    
    //INC rr
    INC_Pair(index){
        const value=this.getPair(index);

        const result= (value+1) & 0xFFFF;

        this.setPair(index,result);

        this._r.m= 2;
        this._r.t= 8;
    },
    //DEC rr
    DEC_Pair(index){
      const value = this.getPair(index);
      
      const result=(value-1) & 0xFFFF;

      this.setPair(index,result);

      this._r.m=2;
      this._r.t=8;
    },
    //ADD HL,rr
    ADD_HL_Pair(index){
        const hl=this.getHL();
        const value=this.getPair(index);
        const result=hl+value;

        let flags=this._r.f & this.FLAG_Z; // preserve Z

        if(((hl & 0x0FFF)+(value & 0x0FFF))>0x0FFF){
            flags |= this.FLAG_H;
        }

        if(result>0xFFFF){
            flags |= this.FLAG_C;
        }

        this._r.h= (result >> 8) & 0xFF;
        this._r.l= result & 0xFF;
        this._r.f= flags;
    },

    exec() {

        const opcode = MMU.rb(this._r.pc++);

        // ADD A,r
        if ((opcode & 0xF8) === 0x80) {

            const source = opcode & 0x07;

            this.ADD_A(source);

            return;
        }
    }
};


//Test code 
Z80._r.a = 10;
Z80._r.e = 20;

Z80.ADD_A(3);

console.log("Ans "+Z80._r.a);
console.log("Flag "+Z80._r.f);