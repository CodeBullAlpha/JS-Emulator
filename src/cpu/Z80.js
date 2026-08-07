Z80= {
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

    add8(a,b){
        const result= a+b;
        let flags=0;

        //Zero
        if((result & 0xFF)===0){
            flags |= this.FLAG_Z;
        }

        //Half carry
        if(((a & 0x0F)+(b & 0x0F))> 0x0F){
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

    sub8(a,b){
        const result= a-b;
        let flags = this.FLAG_N;

        //Zero
        if((result & 0xFF)===0){
            flags |= this.FLAG_Z;
        }

        //Half borrow
        if((a & 0x0F)<(b & 0x0F)){
            flags |= this.FLAG_H;
        }

        //Borrow
        if(a<b){
            flags |= this/FLAG_C
        }

        return {
            value: result & 0xFF,
            flags
        };
    },

    ADD_A_E(){
        const result= this.add8(this._r.a,this._r.e);

        this._r.a=result.value;
        this._r.f=result.flags;

        this._r.m=1;
        this._r.t=4
    }
};


//Test code 
Z80._r.a = 10;
Z80._r.e = 20;

Z80.ADD_A_E();

console.log("Ans "+Z80._r.a);
console.log("Flag "+Z80._r.f);