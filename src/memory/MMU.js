//interface that will talk with the cpu
const MMU = {

    memory: new Uint8Array(0x10000),

    //Read 8-bit byte
    rb: function(addr){
        return this.memory[addr & 0xFFFF];
    },

    //Read 16-bit word from a given address
    rw: function(addr){
        const low=this.rb(addr);
        const high=this.rb(addr+1);

        return low | (high<<8); //shift bits to the leftg by 8 bits
    },

    //Write 8-bit byte to a given address
    wb: function(addr,val){
        this.memory[addr & 0xFFFF]=val & 0xFF;
    },

    //Write 16-bit word to a given address
    ww: function(addr,val){
        this.wb(addr,val);
        this.wb(addr+1,val>>8);
    }
}

export default MMU;
