#pragma once
#include "choc/audio/choc_AudioFileFormat_WAV.h"
#include "choc/audio/choc_AudioFileFormat_FLAC.h"
#include "choc/memory/choc_Base64.h"
#include "choc/text/choc_JSON.h"
#include <atomic>
#include <thread>
#include <mutex>
#include <condition_variable>
#include <filesystem>
#include <fstream>
#include <deque>
#include <unordered_map>

namespace mtz {
namespace fs = std::filesystem;
using View = choc::value::ValueView;
using Value = choc::value::Value;
inline std::string readText(const fs::path& p) {
    std::ifstream f(p, std::ios::binary);
    if (!f || fs::file_size(p)>8388608) throw std::runtime_error("Cannot open "+p.u8string());
    return {std::istreambuf_iterator<char>(f), {}};
}
inline bool audio(const fs::path& p) {
    auto ext=p.extension().u8string();
    for(auto& c:ext) if(c>='A'&&c<='Z') c+=32;
    return ext==".wav" || ext==".flac";
}
inline Value scan(const fs::path& p) {
    std::vector<std::string> paths;
    if(fs::is_directory(p)) {
        for(auto& item:fs::recursive_directory_iterator(p,fs::directory_options::skip_permission_denied)) {
            if(item.is_regular_file()&&audio(item.path())) paths.push_back(item.path().u8string());
            if(paths.size()>512) throw std::runtime_error("Choose a smaller directory (512 samples maximum)");
        }
    } else if(audio(p)&&fs::is_regular_file(p)) paths.push_back(p.u8string());
    std::sort(paths.begin(),paths.end());
    auto result=choc::value::createEmptyArray();
    for(auto& s:paths) result.addArrayElement(s);
    return result;
}
inline std::string cacheDrop(View msg) {
    auto ext=fs::u8path(msg["name"].toString()).extension();
    auto data=msg["data"].getString();
    std::string bytes;
    if(!audio(fs::u8path(msg["name"].toString())) ||
       data.size()>45000000 || !choc::base64::decodeToContainer(bytes,data))
        throw std::runtime_error("Invalid or oversized sample");
    auto home=std::getenv("LOCALAPPDATA");
    if(!home) throw std::runtime_error("No local app data directory");
    auto dir=fs::path(home)/"MTZ"/"Samples";
    fs::create_directories(dir);
    auto file=dir/(std::to_string(std::hash<std::string>{}(bytes)) + ext.u8string());
    if(!fs::exists(file)) {
        std::ofstream out(file,std::ios::binary);
        out.write(bytes.data(),bytes.size());
        out.close();
        if(!out) throw std::runtime_error("Could not cache sample");
    }
    return file.u8string();
}
struct Sample {
    double rate;
    int size;
    choc::buffer::ChannelArrayBuffer<float> pcm;
};
struct Library {
    choc::audio::AudioFileFormatList formats;
    std::unordered_map<std::string,std::weak_ptr<Sample>> cache;
    Library(){
        formats.addFormat<choc::audio::WAVAudioFileFormat<false>>();
        formats.addFormat<choc::audio::FLACAudioFileFormat<false>>();
    }
    std::shared_ptr<Sample> load(const std::string& path, size_t& budget){
        auto file=fs::u8path(path);
        if(!audio(file)||!fs::is_regular_file(file)) return {};
        auto key=path+"|"+std::to_string(fs::last_write_time(file).time_since_epoch().count());
        if(auto hit=cache[key].lock()){
            auto bytes=size_t(hit->size)*8;
            if(bytes>budget) return {};
            budget-=bytes;
            return hit;
        }
        auto reader=formats.createReader(file);
        if(!reader) return {};
        auto& props=reader->getProperties();
        if(!props.numFrames || props.numFrames>8000000 || props.numFrames*8>budget ||
           props.numChannels<1 || props.numChannels>2 || !(props.sampleRate>=1000 && props.sampleRate<=768000)) return {};
        auto s=std::make_shared<Sample>();
        s->rate=props.sampleRate;
        s->size=int(props.numFrames);
        s->pcm=choc::buffer::ChannelArrayBuffer<float>(props.numChannels,uint32_t(s->size));
        if(!reader->readFrames(0,s->pcm.getView())) return {};
        budget-=props.numFrames*8;
        cache[key]=s;
        return s;
    }
};

// Single producer, single audio consumer. Destruction always happens off the audio thread.
template<class Bank> struct Exchange {
    std::atomic<Bank*> pending{nullptr}, retired{nullptr};
    Bank* current=nullptr;
    void collect(){
        auto old=retired.exchange(nullptr);
        while(old){auto prev=old->previous;delete old;old=prev;}
    }
    ~Exchange(){delete pending.load(); collect(); delete current;}
    void publish(std::unique_ptr<Bank> next){
        collect();
        delete pending.exchange(next.release());
    }
    Bank* beginBlock() noexcept {
        if(pending.load())
            if(auto next=pending.exchange(nullptr)) {
                if(current){
                    current->previous=retired.load();
                    while(!retired.compare_exchange_weak(current->previous,current)) {}
                }
                current=next;
            }
        return current;
    }
};
}
