# Building the API
I'm a busy guy, the dataset seemed to only contain a few thousand records, so I just used AI to write an endpoint that pre-loads the data into memory and precomputes an index. Exact match search runs on a tiny server in about 1-2ms on this index, so I didn't optimize there beyond the AI-suggested indexing strategy. Distance in wires is the enemy for achieving under 30ms response time, you can't beat the speed of light (probably), so I spun up instances in a few regions using fly.io - Germany, New York, and Dallas (I'm Houston based, I hope you are near Germany or New York). For global 30ms you would need a lot of instances with local indexes.

I made a silly frontend that appears to be faster than it really is with a dumb trick. If I knew more about the business side of the real dataset (source, how the search was used, etc.) I could set a cadence for recomputing the index, come up with something else.

